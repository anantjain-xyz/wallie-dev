-- A message posted while a worker is claiming the bot's queued turn must not
-- join the turn that is starting: once the claim commits, the post enqueues a
-- new queued turn behind the running one (docs/architecture/bots.md).
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select no_plan();

insert into auth.users(id, email) values ('b0710000-0000-4000-8000-000000000001', 'bot-concurrency@example.test');
insert into public.workspaces(id, slug, name) values
  ('b0710000-0000-4000-8000-000000000101', 'bot-concurrency', 'Bot concurrency');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  ('b0710000-0000-4000-8000-000000000201', 'b0710000-0000-4000-8000-000000000101',
    'b0710000-0000-4000-8000-000000000001', 'human', 'owner');
insert into public.bots(id, workspace_id, owner_member_id, is_default) values
  ('b0710000-0000-4000-8000-000000000301', 'b0710000-0000-4000-8000-000000000101',
    'b0710000-0000-4000-8000-000000000201', true);
commit;
begin;

select extensions.dblink_connect('bot_poster', coalesce(nullif(current_setting('wallie.test_db_connection', true), ''),
  'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'));
select extensions.dblink_connect('bot_claimer', coalesce(nullif(current_setting('wallie.test_db_connection', true), ''),
  'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'));
select extensions.dblink_exec('bot_poster', 'set application_name = ''bot_post_contender''; set statement_timeout = ''15s''; '
  || 'set request.jwt.claim.role = ''authenticated''; '
  || 'set request.jwt.claim.sub = ''b0710000-0000-4000-8000-000000000001''; set role authenticated');
select extensions.dblink_exec('bot_claimer', 'set request.jwt.claim.role = ''service_role''; set role service_role');

create temp table first_post as
select * from extensions.dblink('bot_poster', $$select turn_id from public.post_bot_message(
  'b0710000-0000-4000-8000-000000000301', 'First', 'b0710000-0000-4000-8000-000000000401')$$) as result(turn_id uuid);
select ok((select turn_id is not null from first_post), 'the first message queues a turn');

-- Hold the claim open, then post a second message.
select extensions.dblink_exec('bot_claimer', 'begin');
select is((select turn_id from extensions.dblink('bot_claimer', 'select turn_id from public.claim_bot_turn()')
  as result(turn_id uuid)), (select turn_id from first_post), 'the worker claims the queued turn and holds it');
select extensions.dblink_send_query('bot_poster', $$select turn_id from public.post_bot_message(
  'b0710000-0000-4000-8000-000000000301', 'Second', 'b0710000-0000-4000-8000-000000000402')$$);
create function pg_temp.wait_bot_poster() returns boolean language plpgsql as $$
declare deadline timestamptz := clock_timestamp() + interval '5 seconds';
begin
  loop
    perform pg_stat_clear_snapshot();
    if exists(select 1 from pg_stat_activity where application_name = 'bot_post_contender'
      and wait_event_type = 'Lock') then return true; end if;
    if clock_timestamp() >= deadline then return false; end if;
    perform pg_sleep(0.01);
  end loop;
end;
$$;
select ok(pg_temp.wait_bot_poster(), 'the post waits for the claim instead of joining the turn it is starting');
select extensions.dblink_exec('bot_claimer', 'commit');
create temp table second_post as
select * from extensions.dblink_get_result('bot_poster') as result(turn_id uuid);
select ok((select turn_id is not null and turn_id <> (select turn_id from first_post) from second_post),
  'after the claim commits, the message gets a new turn');
select results_eq($$select id, status::text from public.bot_turns
  where bot_id = 'b0710000-0000-4000-8000-000000000301' order by queued_at$$,
  $$values ((select turn_id from first_post), 'running'), ((select turn_id from second_post), 'queued')$$,
  'the bot has the claimed turn running and the new turn queued behind it');

select extensions.dblink_disconnect('bot_poster');
select extensions.dblink_disconnect('bot_claimer');
delete from public.workspaces where id = 'b0710000-0000-4000-8000-000000000101';
delete from auth.users where id = 'b0710000-0000-4000-8000-000000000001';
select * from finish();
commit;
