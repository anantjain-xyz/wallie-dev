-- A member who dismisses a new-session card while the worker is starting it:
-- the bot row lock decides, and a dismissed card never leaves a session behind
-- (migration 20261225190400_bot_auto_start_session, docs/architecture/bots.md).
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select no_plan();

insert into auth.users(id, email) values ('b0720000-0000-4000-8000-000000000001', 'bot-start-race@example.test');
insert into public.workspaces(id, slug, name) values
  ('b0720000-0000-4000-8000-000000000101', 'bot-start-race', 'Bot start race');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  ('b0720000-0000-4000-8000-000000000201', 'b0720000-0000-4000-8000-000000000101',
    'b0720000-0000-4000-8000-000000000001', 'human', 'owner');
insert into public.pipelines(id, workspace_id, name, is_default) values
  ('b0720000-0000-4000-8000-000000000401', 'b0720000-0000-4000-8000-000000000101', 'Race pipeline', true);
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md) values
  ('b0720000-0000-4000-8000-000000000402', 'b0720000-0000-4000-8000-000000000401',
    'b0720000-0000-4000-8000-000000000101', 1, 'plan', 'Plan', 'Plan it.');
-- Joining gave the member a default bot; this replaces it with a known id.
delete from public.bots where owner_member_id = 'b0720000-0000-4000-8000-000000000201';
insert into public.bots(id, workspace_id, owner_member_id, is_default) values
  ('b0720000-0000-4000-8000-000000000301', 'b0720000-0000-4000-8000-000000000101',
    'b0720000-0000-4000-8000-000000000201', true);
commit;
begin;

select extensions.dblink_connect('start_member', coalesce(nullif(current_setting('wallie.test_db_connection', true), ''),
  'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'));
select extensions.dblink_connect('start_worker', coalesce(nullif(current_setting('wallie.test_db_connection', true), ''),
  'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'));
select extensions.dblink_exec('start_member', 'set statement_timeout = ''15s''; '
  || 'set request.jwt.claim.role = ''authenticated''; '
  || 'set request.jwt.claim.sub = ''b0720000-0000-4000-8000-000000000001''; set role authenticated');
select extensions.dblink_exec('start_worker', 'set application_name = ''bot_start_contender''; '
  || 'set statement_timeout = ''15s''; set request.jwt.claim.role = ''service_role''; set role service_role');

select ok((select turn_id is not null from extensions.dblink('start_member', $$select turn_id from public.post_bot_message(
  'b0720000-0000-4000-8000-000000000301', 'Start a session.', 'b0720000-0000-4000-8000-000000000302')$$)
  as result(turn_id uuid)), 'fixture: the member asks for a session');
create temp table claim as
select * from extensions.dblink('start_worker', 'select turn_id, attempt_id, lease_id from public.claim_bot_turn()')
  as result(turn_id uuid, attempt_id uuid, lease_id uuid);
create temp table card as
select * from extensions.dblink('start_worker', (select format(
  $$select (public.propose_bot_session_action(%L, %L, %L, 0, %L, 'create_session', null,
    '{"factory":"default","prompt":"Raced work."}')->'card'->>'message_id')::uuid$$,
  turn_id, attempt_id, lease_id, internal.bot_step_uuid('wallie.bot-turn-message.v1', turn_id, 0)) from claim))
  as result(id uuid);
select ok((select id is not null from card), 'fixture: the worker stores the card');

-- The dismissal is open when the start reads the card, and commits while the
-- start waits for the bot row with its session already created.
select extensions.dblink_exec('start_member', 'begin');
select is((select outcome from extensions.dblink('start_member', (select format(
  $$select payload->>'outcome' from public.resolve_bot_card('b0720000-0000-4000-8000-000000000301', %L, 'dismissed')$$,
  id) from card)) as result(outcome text)), 'dismissed', 'the member dismisses the card and holds the dismissal open');
select extensions.dblink_send_query('start_worker', (select format(
  'select public.start_bot_new_session(%L, %L, %L, %L, %L, %L, %L)',
  claim.turn_id, claim.attempt_id, claim.lease_id, card.id, 'Raced work', 'codex', 'fixture-model') from claim, card));
create function pg_temp.wait_bot_start() returns boolean language plpgsql as $$
declare deadline timestamptz := clock_timestamp() + interval '5 seconds';
begin
  loop
    perform pg_stat_clear_snapshot();
    if exists(select 1 from pg_stat_activity where application_name = 'bot_start_contender'
      and wait_event_type = 'Lock') then return true; end if;
    if clock_timestamp() >= deadline then return false; end if;
    perform pg_sleep(0.01);
  end loop;
end;
$$;
select ok(pg_temp.wait_bot_start(), 'the start waits for the open dismissal');
select extensions.dblink_exec('start_member', 'commit');
select is((select body from extensions.dblink_get_result('start_worker') as result(body jsonb)),
  '{"status":"refused","code":"invalid_state","reason":"dismissed"}'::jsonb,
  'the start reports the dismissal instead of a started session');
select is((select count(*)::integer from public.sessions
  where workspace_id = 'b0720000-0000-4000-8000-000000000101'), 0,
  'the session the start had created is rolled back');
select results_eq($$select payload->>'outcome' from public.bot_messages
  where bot_id = 'b0720000-0000-4000-8000-000000000301' and payload->>'code' = 'card_resolved'$$,
  $$values ('dismissed')$$, 'the card keeps the member''s dismissal');

select extensions.dblink_disconnect('start_member');
select extensions.dblink_disconnect('start_worker');
delete from public.workspaces where id = 'b0720000-0000-4000-8000-000000000101';
delete from auth.users where id = 'b0720000-0000-4000-8000-000000000001';
select * from finish();
commit;
