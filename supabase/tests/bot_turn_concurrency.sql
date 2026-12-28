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
-- Joining gave the member a default bot; this replaces it with a known id.
delete from public.bots where owner_member_id = 'b0710000-0000-4000-8000-000000000201';
insert into public.bots(id, workspace_id, owner_member_id, is_default) values
  ('b0710000-0000-4000-8000-000000000301', 'b0710000-0000-4000-8000-000000000101',
    'b0710000-0000-4000-8000-000000000201', true);

-- A second member's default bot with two queued brief turns, for the claim
-- race at the end. Committed here so the dblink sessions see them.
insert into auth.users(id, email) values ('b0710000-0000-4000-8000-000000000002', 'bot-concurrency-2@example.test');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  ('b0710000-0000-4000-8000-000000000202', 'b0710000-0000-4000-8000-000000000101',
    'b0710000-0000-4000-8000-000000000002', 'human', 'member');
-- Joining gave the member a default bot; this replaces it with a known id.
delete from public.bots where owner_member_id = 'b0710000-0000-4000-8000-000000000202';
insert into public.bots(id, workspace_id, owner_member_id, is_default) values
  ('b0710000-0000-4000-8000-000000000302', 'b0710000-0000-4000-8000-000000000101',
    'b0710000-0000-4000-8000-000000000202', true);
insert into public.bot_turns(id, bot_id, workspace_id, wake_reason, brief_of_message_id)
select turn.id, b.id, b.workspace_id, 'session_event',
  (internal.append_bot_message(b, null, gen_random_uuid(), 'system', 'notice', turn.notice,
    jsonb_build_object('code', 'session_event', 'event', 'review_ready', 'session', jsonb_build_object('number', 0)))).id
from public.bots b
cross join (values
  ('b0710000-0000-4000-8000-000000000501'::uuid, 'First notice'),
  ('b0710000-0000-4000-8000-000000000502'::uuid, 'Second notice')) as turn(id, notice)
where b.id = 'b0710000-0000-4000-8000-000000000302';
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

-- Two queued brief turns of one bot and two workers claiming at once: the
-- second claim must not start (or fail on) the bot's other turn. The first
-- bot's queued turn waits behind its running one, so only the briefs are ready.
select extensions.dblink_connect('bot_claimer_2', coalesce(nullif(current_setting('wallie.test_db_connection', true), ''),
  'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'));
select extensions.dblink_exec('bot_claimer_2', 'set statement_timeout = ''5s''; '
  || 'set request.jwt.claim.role = ''service_role''; set role service_role');
select extensions.dblink_exec('bot_claimer', 'begin');
select is((select turn_id from extensions.dblink('bot_claimer', 'select turn_id from public.claim_bot_turn()')
  as result(turn_id uuid)), 'b0710000-0000-4000-8000-000000000501'::uuid,
  'one worker claims the bot''s oldest brief turn and holds the claim open');
select is((select count(*) from extensions.dblink('bot_claimer_2', 'select turn_id from public.claim_bot_turn()')
  as result(turn_id uuid)), 0::bigint,
  'a second worker claims nothing for that bot while the claim is open, instead of waiting or failing');
select extensions.dblink_exec('bot_claimer', 'commit');
select is((select count(*) from extensions.dblink('bot_claimer_2', 'select turn_id from public.claim_bot_turn()')
  as result(turn_id uuid)), 0::bigint, 'and nothing while that brief runs');
select results_eq($$select id, status::text from public.bot_turns
  where bot_id = 'b0710000-0000-4000-8000-000000000302' order by id$$,
  $$values ('b0710000-0000-4000-8000-000000000501'::uuid, 'running'),
    ('b0710000-0000-4000-8000-000000000502'::uuid, 'queued')$$,
  'the bot has one brief running and the other still queued');
select ok((select finished from extensions.dblink('bot_claimer', $$select public.finish_bot_turn(turn.id,
  turn.attempt_id, turn.lease_id, 'succeeded', null, null, null, null, null) from public.bot_turns turn
  where turn.id = 'b0710000-0000-4000-8000-000000000501'$$) as result(finished boolean)),
  'the first brief finishes');
select is((select turn_id from extensions.dblink('bot_claimer_2', 'select turn_id from public.claim_bot_turn()')
  as result(turn_id uuid)), 'b0710000-0000-4000-8000-000000000502'::uuid,
  'once the first brief finishes, the next claim starts the second');

select extensions.dblink_disconnect('bot_poster');
select extensions.dblink_disconnect('bot_claimer');
select extensions.dblink_disconnect('bot_claimer_2');
delete from public.workspaces where id = 'b0710000-0000-4000-8000-000000000101';
delete from auth.users where id in ('b0710000-0000-4000-8000-000000000001', 'b0710000-0000-4000-8000-000000000002');
select * from finish();
commit;
