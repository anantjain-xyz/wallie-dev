-- A session transition never waits on a bot (migration
-- 20261220203900_bot_session_events, docs/architecture/bots.md). While another
-- transaction holds the recipient bot's row, a session still enters review at
-- once (its trigger only inserts an outbox row), and the drain defers the
-- event on its lock timeout instead of failing or dropping it.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

-- Committed fixture in the seeded workspace: the seeded owner's default bot
-- (session-event notices go to default bots only, migration
-- 20261220204200_bot_management), created here unless it already exists, and
-- a plan-stage session with an artifact ready for review.
insert into public.bots(id, workspace_id, owner_member_id, is_default, name)
select 'b0750000-0000-4000-8000-000000000701', 'b1b2c3d4-0001-4000-8000-000000000001',
  'c1b2c3d4-0001-4000-8000-000000000001', true, 'Wallie'
where not exists (select 1 from public.bots
  where owner_member_id = 'c1b2c3d4-0001-4000-8000-000000000001' and is_default);
create temporary table lock_proof_bot on commit preserve rows as
select id from public.bots
where owner_member_id = 'c1b2c3d4-0001-4000-8000-000000000001' and is_default;
insert into public.sessions(id, workspace_id, number, title, prompt_md, creator_member_id, pipeline_id, current_stage_id)
select 'b0750000-0000-4000-8000-000000000301', stage.workspace_id, 99007001, 'Bot lock proof', 'p',
  'c1b2c3d4-0001-4000-8000-000000000001', stage.pipeline_id, stage.id
from public.pipeline_stages stage join public.pipelines pipeline on pipeline.id = stage.pipeline_id
where stage.workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001' and pipeline.is_default and stage.slug = 'plan';
insert into public.session_selected_stages(session_id, workspace_id, stage_id)
select id, workspace_id, current_stage_id from public.sessions where id = 'b0750000-0000-4000-8000-000000000301'
on conflict do nothing;
insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
select 'b0750000-0000-4000-8000-000000000401', s.workspace_id, s.id, s.current_stage_id, 'plan', 1, to_jsonb('Plan'::text)
from public.sessions s where s.id = 'b0750000-0000-4000-8000-000000000301';
commit;

begin;
set local "request.jwt.claim.role" = 'service_role';
-- Only this test's events (rolled back).
delete from internal.bot_session_events;

select extensions.dblink_connect('bot_locker', coalesce(nullif(current_setting('wallie.test_db_connection', true), ''),
  'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'));
select extensions.dblink_exec('bot_locker', 'begin');
select is((select locked from extensions.dblink('bot_locker',
    format('select id from public.bots where id = %L for update', (select id from lock_proof_bot)))
    as result(locked uuid)), (select id from lock_proof_bot), 'another transaction holds the default bot row');

set local statement_timeout = '3s';
select lives_ok($$update public.sessions set phase_status = 'awaiting_review',
    current_artifact_id = 'b0750000-0000-4000-8000-000000000401', current_artifact_version = 1
  where id = 'b0750000-0000-4000-8000-000000000301'$$,
  'the session enters review without waiting for the locked bot');
select is((select count(*)::integer from internal.bot_session_events
    where session_id = 'b0750000-0000-4000-8000-000000000301' and event = 'review_ready'), 1,
  'and records its event');

-- The drain sets its own 2-second lock timeout; nothing here shortens it.
set local statement_timeout = '10s';
select is(public.drain_bot_session_events(10), '{"events":0,"notices":0,"failed":0,"has_more":true}'::jsonb,
  'the drain gives up on the locked bot and reports more work');
select is((select count(*)::integer from internal.bot_session_events
    where session_id = 'b0750000-0000-4000-8000-000000000301'), 1, 'the event stays queued');
select is((select count(*)::integer from public.bot_messages
    where bot_id = (select id from lock_proof_bot) and payload->>'code' = 'session_event'
      and payload->'session'->>'id' = 'b0750000-0000-4000-8000-000000000301'),
  0, 'and nothing was appended');

select extensions.dblink_exec('bot_locker', 'rollback');
select is((public.drain_bot_session_events(10)->>'events')::integer, 1, 'once the lock is gone the event drains');
select is((select body_md from public.bot_messages
    where bot_id = (select id from lock_proof_bot) and payload->>'code' = 'session_event'
      and payload->'session'->>'id' = 'b0750000-0000-4000-8000-000000000301'),
  'The Plan stage (version 1) of #99007001 "Bot lock proof" is ready for review.', 'and the owner is told');

select extensions.dblink_disconnect('bot_locker');
select * from finish();
rollback;

begin;
delete from public.sessions where id = 'b0750000-0000-4000-8000-000000000301';
delete from public.bots where id = 'b0750000-0000-4000-8000-000000000701';
commit;
drop table lock_proof_bot;
