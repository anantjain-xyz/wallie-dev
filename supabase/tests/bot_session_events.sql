-- Bot session-event notices and unread (migration 20261220203900_bot_session_events,
-- docs/architecture/bots.md). Covers the outbox triggers, each event kind from
-- the transition to the notice (through the real session RPCs for review,
-- approval and failure), recipients (reviewer, creator, member without factory
-- access, benchmark sessions, archived bots, inactive owners, other
-- workspaces), stale review and clarification events, dedupe on re-drain, the
-- per-bot cap, mark_bot_read and my_bot_unread, and RLS for a non-owner.
-- supabase/tests/bot_session_events_concurrency.sql covers a transition while
-- a bot row is locked.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('b0740000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.login(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claim.sub', pg_temp.id(n)::text, true);
$$;
create function pg_temp.as_service() returns void language sql as $$
  select set_config('request.jwt.claim.role', 'service_role', true),
    set_config('request.jwt.claim.sub', '', true);
$$;
create function pg_temp.drain() returns jsonb language plpgsql as $$
declare result jsonb;
begin
  perform pg_temp.as_service();
  set local role service_role;
  result := public.drain_bot_session_events(100);
  reset role;
  return result;
end;
$$;
-- The session events a member's bot was told about, as "event:number", in order.
create function pg_temp.events(member integer) returns text[] language sql as $$
  select coalesce(array_agg((m.payload->>'event') || ':' || (m.payload->'session'->>'number') order by m.sequence),
    '{}')
  from public.bot_messages m where m.bot_id = pg_temp.id(700 + member) and m.payload->>'code' = 'session_event'
$$;
create function pg_temp.notice(member integer, event text, session_number integer) returns public.bot_messages
language sql as $$
  select m.* from public.bot_messages m
  where m.bot_id = pg_temp.id(700 + member) and m.payload->>'code' = 'session_event'
    and m.payload->>'event' = event and (m.payload->'session'->>'number')::integer = session_number
$$;
create function pg_temp.outbox() returns text[] language sql as $$
  select coalesce(array_agg(e.event || ':' || coalesce(s.number::text, '?') order by e.id), '{}')
  from internal.bot_session_events e left join public.sessions s on s.id = e.session_id
$$;

-- ===========================================================================
-- Catalog and grants
-- ===========================================================================
select ok(has_function_privilege('service_role', 'public.drain_bot_session_events(integer)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.drain_bot_session_events(integer)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.drain_bot_session_events(integer)', 'EXECUTE'),
  'only the service role drains session events');
select ok(has_function_privilege('authenticated', 'public.mark_bot_read(uuid,integer)', 'EXECUTE')
    and not has_function_privilege('service_role', 'public.mark_bot_read(uuid,integer)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.mark_bot_read(uuid,integer)', 'EXECUTE'),
  'only signed-in members mark a bot read');
select ok(has_function_privilege('authenticated', 'public.my_bot_unread(uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.my_bot_unread(uuid)', 'EXECUTE'),
  'signed-in members read their unread count');
select ok(bool_and(not has_function_privilege(role, signature, 'EXECUTE')),
  'the event helpers and trigger functions are not callable by API roles')
from unnest(array['authenticated', 'anon', 'service_role']) role
cross join unnest(array[
  'internal.record_bot_session_event_for_session()',
  'internal.record_bot_session_event_for_job()',
  'internal.record_bot_session_event_for_clarification()',
  'internal.bot_session_event_limits()',
  'internal.bot_session_event_request_id(uuid,text,text)',
  'internal.append_bot_session_notice(public.sessions,text,uuid,text,text,text,jsonb)',
  'internal.deliver_bot_session_event(internal.bot_session_events)',
  'internal.bot_unread_count(uuid,integer)'
]::regprocedure[]) signature;
select ok(bool_and(not has_table_privilege(role, 'internal.bot_session_events', privilege)),
  'no API role reads or writes the outbox directly')
from unnest(array['authenticated', 'anon', 'service_role']) role
cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) privilege;
select ok(bool_and(proc.prosecdef and proc.proconfig @> array['search_path=""']),
  'the RPCs and trigger functions are security definer with an empty search_path')
from pg_proc proc
where proc.oid in ('public.drain_bot_session_events(integer)'::regprocedure,
  'public.mark_bot_read(uuid,integer)'::regprocedure, 'public.my_bot_unread(uuid)'::regprocedure,
  'internal.record_bot_session_event_for_session()'::regprocedure,
  'internal.record_bot_session_event_for_job()'::regprocedure,
  'internal.record_bot_session_event_for_clarification()'::regprocedure);
-- A transition only inserts one outbox row: the trigger functions never read
-- or lock a bot, a member or a session.
select ok(bool_and(proc.prosrc !~* '(bots|bot_messages|bot_turns|workspace_members|for update|for share|select)'),
  'the trigger functions do nothing but insert the outbox row')
from pg_proc proc
where proc.oid in ('internal.record_bot_session_event_for_session()'::regprocedure,
  'internal.record_bot_session_event_for_job()'::regprocedure,
  'internal.record_bot_session_event_for_clarification()'::regprocedure);
select is((select count(*)::integer from pg_trigger
    where tgname in ('bot_session_event_review_ready', 'bot_session_event_session_done',
      'bot_session_event_budget_exhausted', 'bot_session_event_job_failed', 'bot_session_event_clarification_asked')
      and tgenabled = 'O' and tgqual is not null),
  5, 'the five outbox triggers are installed, each with a WHEN clause');
select is(internal.bot_session_event_limits(), row(100, 50, 100)::record,
  'caps: 100 notices per bot per rolling day, 50 recipients per event, 100 events per drain');

select is(internal.bot_session_event_request_id(pg_temp.id(1), 'review_ready', 'x:1'),
  internal.bot_session_event_request_id(pg_temp.id(1), 'review_ready', 'x:1'), 'notice request ids are deterministic');
select ok(internal.bot_session_event_request_id(pg_temp.id(1), 'review_ready', 'x:1')
    <> internal.bot_session_event_request_id(pg_temp.id(2), 'review_ready', 'x:1')
    and internal.bot_session_event_request_id(pg_temp.id(1), 'review_ready', 'x:1')
      <> internal.bot_session_event_request_id(pg_temp.id(1), 'session_done', 'x:1')
    and internal.bot_session_event_request_id(pg_temp.id(1), 'review_ready', 'x:1')::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
  'and differ per bot and event, as version 8 UUIDs');

-- ===========================================================================
-- Fixture
-- ===========================================================================
-- W1 (101): 1 owner (creator), 2 member, 3 member (factory grant revoked),
-- 4 admin (bot archived), 5 member (inactive), 6 member (creator).
-- W2 (102): 7 owner. Each member n has bot 700+n.
insert into auth.users(id, email)
select pg_temp.id(n), 'bot-events-' || n || '@example.test' from generate_series(1, 7) n;
insert into public.workspaces(id, slug, name) values
  (pg_temp.id(101), 'bot-events-one', 'Bot events one'),
  (pg_temp.id(102), 'bot-events-two', 'Bot events two');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active, full_name) values
  (pg_temp.id(1), pg_temp.id(101), pg_temp.id(1), 'human', 'owner', true, 'Owner One'),
  (pg_temp.id(2), pg_temp.id(101), pg_temp.id(2), 'human', 'member', true, 'Member Two'),
  (pg_temp.id(3), pg_temp.id(101), pg_temp.id(3), 'human', 'member', true, 'Member Three'),
  (pg_temp.id(4), pg_temp.id(101), pg_temp.id(4), 'human', 'admin', true, 'Admin Four'),
  (pg_temp.id(5), pg_temp.id(101), pg_temp.id(5), 'human', 'member', true, 'Member Five'),
  (pg_temp.id(6), pg_temp.id(101), pg_temp.id(6), 'human', 'member', true, 'Member Six'),
  (pg_temp.id(7), pg_temp.id(102), pg_temp.id(7), 'human', 'owner', true, 'Owner Seven');
insert into public.bots(id, workspace_id, owner_member_id, is_default, created_at)
select pg_temp.id(700 + n), case when n = 7 then pg_temp.id(102) else pg_temp.id(101) end, pg_temp.id(n), true,
  now() - make_interval(mins => 10 - n)
from generate_series(1, 7) n;
update public.bots set status = 'archived' where id = pg_temp.id(704);
update public.workspace_members set is_active = false where id = pg_temp.id(5);
create temp table fixture_factories as
select factory.slug, factory.id, factory.workspace_id from public.factories factory
where factory.workspace_id in (pg_temp.id(101), pg_temp.id(102));
create function pg_temp.factory(ws integer) returns uuid language sql stable as $$
  select id from fixture_factories where workspace_id = pg_temp.id(ws) and slug = 'default'
$$;

select pg_temp.as_service();
insert into public.pipelines(id, workspace_id, factory_id, name) values
  (pg_temp.id(201), pg_temp.id(101), pg_temp.factory(101), 'Events pipeline'),
  (pg_temp.id(202), pg_temp.id(102), pg_temp.factory(102), 'Foreign pipeline');
-- plan: owners and admins approve. build: anyone approves.
insert into public.pipeline_stages(id, workspace_id, pipeline_id, position, slug, name, anyone_can_approve) values
  (pg_temp.id(211), pg_temp.id(101), pg_temp.id(201), 1, 'plan', 'Plan', false),
  (pg_temp.id(212), pg_temp.id(101), pg_temp.id(201), 2, 'build', 'Build', true),
  (pg_temp.id(213), pg_temp.id(102), pg_temp.id(202), 1, 'plan', 'Plan', true);

-- Sessions (all start in_progress): #1 plan by 1, #2 build by 6, #3 plan with
-- a clarification by 1, #4 benchmark build, #5 plan by 1 (goes stale), #6
-- build by 6 (fails), #7 build by 3 (fails; no access), #8 build by 1
-- (exhausted), #9 build by 1 (approved), #10 build by 1 (approved, then
-- reopened), #11 build by 2 (cap). W2: #20 plan by 7.
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id,
  creator_member_id, execution_purpose)
select pg_temp.id(300 + n), pg_temp.id(101), pg_temp.factory(101), case when n = 4 then -4 else n end,
  case n when 1 then E'Alpha\nlogin "fix"' else 'Session ' || n end, 'p', pg_temp.id(201),
  case when n in (1, 3, 5) then pg_temp.id(211) else pg_temp.id(212) end,
  case n when 2 then pg_temp.id(6) when 4 then null when 6 then pg_temp.id(6) when 7 then pg_temp.id(3)
    when 11 then pg_temp.id(2) else pg_temp.id(1) end,
  case when n = 4 then 'benchmark' else 'production' end
from generate_series(1, 11) n;
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id,
  creator_member_id)
values (pg_temp.id(320), pg_temp.id(102), pg_temp.factory(102), 20, 'Foreign twenty', 'p', pg_temp.id(202),
  pg_temp.id(213), pg_temp.id(7));
insert into public.session_selected_stages(session_id, workspace_id, stage_id)
select s.id, s.workspace_id, s.current_stage_id from public.sessions s
where s.workspace_id in (pg_temp.id(101), pg_temp.id(102))
on conflict do nothing;
insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
select pg_temp.id(400 + s.number % 100), s.workspace_id, s.id, s.current_stage_id, stage.slug, 1,
  to_jsonb('Artifact'::text)
from public.sessions s join public.pipeline_stages stage on stage.id = s.current_stage_id
where s.id in (pg_temp.id(301), pg_temp.id(302), pg_temp.id(303), pg_temp.id(305), pg_temp.id(320));
insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
values (pg_temp.id(404), pg_temp.id(101), pg_temp.id(304), pg_temp.id(212), 'build', 1, to_jsonb('Bench'::text));

-- Member 3 created #7, then lost the factory grant.
select ok(internal.member_can_access_factory(pg_temp.id(101), pg_temp.factory(101), pg_temp.id(3)),
  'fixture: member 3 can see the default factory before the grant is revoked');
update public.factory_members set revoked_at = now() where member_id = pg_temp.id(3);
select ok(not internal.member_can_access_factory(pg_temp.id(101), pg_temp.factory(101), pg_temp.id(3)),
  'fixture: and cannot after');

create function pg_temp.enter_review(session_n integer, artifact_n integer) returns void language sql as $$
  update public.sessions set phase_status = 'awaiting_review', current_artifact_id = pg_temp.id(artifact_n),
    current_artifact_version = 1
  where id = pg_temp.id(session_n)
$$;

-- Leftovers from the seed and other fixtures are not this test's events.
delete from internal.bot_session_events;

-- ===========================================================================
-- Triggers
-- ===========================================================================
select pg_temp.enter_review(301, 401);
select is(pg_temp.outbox(), array['review_ready:1'], 'entering review records one outbox row');
select ok((select e.artifact_id = pg_temp.id(401) and e.workspace_id = pg_temp.id(101) and e.job_id is null
  from internal.bot_session_events e), 'naming the artifact in review');
update public.sessions set title = 'Alpha login fix', artifact_review_revision = artifact_review_revision + 1
where id = pg_temp.id(301);
select is(pg_temp.outbox(), array['review_ready:1'], 'other session updates record nothing');
select pg_temp.enter_review(304, 404);
select is(pg_temp.outbox(), array['review_ready:1'], 'a benchmark session records nothing');
update public.sessions set title = E'Alpha\nlogin "fix"' where id = pg_temp.id(301);

-- ===========================================================================
-- review_ready: reviewers who can see the session
-- ===========================================================================
select is(pg_temp.drain(), '{"events":1,"notices":1,"failed":0,"has_more":false}'::jsonb,
  'the drain delivers the event and reports one notice');
select is(pg_temp.outbox(), '{}'::text[], 'and removes the drained row');
select is(pg_temp.events(1), array['review_ready:1'], 'the owner, who may review the plan, is told');
select ok(pg_temp.events(2) = '{}' and pg_temp.events(3) = '{}' and pg_temp.events(4) = '{}'
    and pg_temp.events(5) = '{}' and pg_temp.events(6) = '{}' and pg_temp.events(7) = '{}',
  'members who may not review the plan, archived bots, inactive owners and other workspaces are not');
select ok((select m.author = 'system' and m.kind = 'notice' and m.turn_id is null
    and m.body_md = 'The Plan stage (version 1) of #1 "Alpha login "fix"" is ready for review.'
    and m.request_id = internal.bot_session_event_request_id(pg_temp.id(701), 'review_ready',
      pg_temp.id(401)::text || ':1')
    and m.payload = jsonb_build_object('code', 'session_event', 'event', 'review_ready',
      'session', jsonb_build_object('id', pg_temp.id(301), 'number', 1, 'title', 'Alpha login "fix"',
        'path', '/w/bot-events-one/sessions/1'),
      'stage', jsonb_build_object('id', pg_temp.id(211), 'slug', 'plan', 'name', 'Plan'),
      'artifact', jsonb_build_object('id', pg_temp.id(401), 'version', 1))
    from pg_temp.notice(1, 'review_ready', 1) m),
  'the notice is one plain sentence with the session, stage and artifact identity');
select is((select count(*)::integer from public.bot_turns where bot_id = pg_temp.id(701)), 0,
  'a notice never enqueues a turn');

select pg_temp.enter_review(302, 402);
select is((pg_temp.drain()->>'notices')::integer, 3, 'a build review reaches every member who may approve it');
select ok(pg_temp.events(1) = array['review_ready:1', 'review_ready:2'] and pg_temp.events(2) = array['review_ready:2']
    and pg_temp.events(6) = array['review_ready:2'],
  'the owner, member two and member six');
select ok(pg_temp.events(3) = '{}' and pg_temp.events(4) = '{}' and pg_temp.events(5) = '{}',
  'not the member without factory access, the archived bot or the inactive owner');

select pg_temp.enter_review(320, 420);
select is((pg_temp.drain()->>'notices')::integer, 1, 'another workspace''s review');
select ok(pg_temp.events(7) = array['review_ready:20'] and pg_temp.events(1) = array['review_ready:1', 'review_ready:2'],
  'reaches only its own workspace');

-- ===========================================================================
-- Staleness and dedupe
-- ===========================================================================
select pg_temp.enter_review(305, 405);
update public.sessions set phase_status = 'rejected' where id = pg_temp.id(305);
select is(pg_temp.drain(), '{"events":1,"notices":0,"failed":0,"has_more":false}'::jsonb,
  'a review that ended before the drain is dropped');
select ok(not ('review_ready:5' = any(pg_temp.events(1))), 'and nobody is told');

insert into internal.bot_session_events(event, workspace_id, session_id, artifact_id)
values ('review_ready', pg_temp.id(101), pg_temp.id(302), pg_temp.id(402)),
  ('review_ready', pg_temp.id(101), pg_temp.id(302), pg_temp.id(402));
select is(pg_temp.drain(), '{"events":2,"notices":0,"failed":0,"has_more":false}'::jsonb,
  'draining the same review again appends nothing');
select is(pg_temp.events(2), array['review_ready:2'], 'one notice per bot and artifact version');

-- ===========================================================================
-- clarification_asked: everyone who can see the session
-- ===========================================================================
-- A clarification targets the specification stage, which in production needs a
-- pinned definition; this fixture keeps live stages instead (as
-- bot_read_tools.sql does). Rolled back with the test.
alter table public.sessions drop constraint specification_requires_pinned_definition;
set local session_replication_role = replica;
update public.sessions set specification_stage_id = pg_temp.id(211) where id = pg_temp.id(303);
set local session_replication_role = origin;
insert into public.session_specification_clarifications(id, workspace_id, factory_id, session_id, stage_id, artifact_id,
  artifact_version, run_id, attempt_count, ordinal, question)
values (pg_temp.id(603), pg_temp.id(101), pg_temp.factory(101), pg_temp.id(303), pg_temp.id(211), pg_temp.id(403),
  1, gen_random_uuid(), 1, 1, 'Which database?');
select is(pg_temp.outbox(), array['clarification_asked:3'], 'asking a question records an outbox row');
select is(pg_temp.drain(), '{"events":1,"notices":0,"failed":0,"has_more":false}'::jsonb,
  'a question on an artifact that is not in review yet is not in the Inbox, so it is dropped');
select pg_temp.enter_review(303, 403);
select is((pg_temp.drain()->>'notices')::integer, 3,
  'when the artifact enters review, its pending question is announced instead of a review');
select ok(pg_temp.events(1) @> array['clarification_asked:3'] and pg_temp.events(2) = array['review_ready:2', 'clarification_asked:3']
    and pg_temp.events(6) = array['review_ready:2', 'clarification_asked:3'],
  'to every member who can see it, approver or not');
select ok(not ('review_ready:3' = any(pg_temp.events(1))) and pg_temp.events(3) = '{}',
  'with no review notice, and not to the member without access');
select ok((select m.body_md = 'The Plan stage (version 1) of #3 "Session 3" has a question waiting for an answer.'
    and m.payload->>'clarification_id' = pg_temp.id(603)::text
    and m.payload->'artifact' = jsonb_build_object('id', pg_temp.id(403), 'version', 1)
    and m.request_id = internal.bot_session_event_request_id(pg_temp.id(702), 'clarification_asked',
      pg_temp.id(603)::text)
    from pg_temp.notice(2, 'clarification_asked', 3) m),
  'the question notice names the clarification');
insert into internal.bot_session_events(event, workspace_id, session_id, artifact_id, clarification_id)
values ('clarification_asked', pg_temp.id(101), pg_temp.id(303), pg_temp.id(403), pg_temp.id(603));
select is((pg_temp.drain()->>'notices')::integer, 0, 'the clarification''s own event, drained late, adds nothing');
set local session_replication_role = replica;
update public.session_specification_clarifications set status = 'answered', answered_at = now(),
  answered_by_member_id = pg_temp.id(1), answer_text = 'Postgres',
  feedback_batch_id = gen_random_uuid(), successor_job_id = gen_random_uuid(), successor_run_id = gen_random_uuid()
where id = pg_temp.id(603);
set local session_replication_role = origin;
insert into internal.bot_session_events(event, workspace_id, session_id, artifact_id, clarification_id)
values ('clarification_asked', pg_temp.id(101), pg_temp.id(303), pg_temp.id(403), pg_temp.id(603));
select is(pg_temp.drain(), '{"events":1,"notices":0,"failed":0,"has_more":false}'::jsonb,
  'an answered question is dropped');

-- ===========================================================================
-- run_failed: the creator, once per failed run
-- ===========================================================================
insert into public.agent_jobs(id, workspace_id, session_id, stage_id, stage_slug, stage_name, trigger_type, status,
  attempt_count, git_continuity_release_revision)
select pg_temp.id(500 + n), pg_temp.id(101), pg_temp.id(300 + n), pg_temp.id(212), 'build', 'Build', 'assignment',
  'running', 1, (select revision from public.get_git_continuity_release_state())
from unnest(array[6, 7, 8]) n;
insert into public.agent_runs(id, workspace_id, session_id, agent_job_id, stage_id, stage_slug, stage_name,
  model_provider, model_name, run_type, attempt_count, status)
select pg_temp.id(800 + n), pg_temp.id(101), pg_temp.id(300 + n), pg_temp.id(500 + n), pg_temp.id(212), 'build',
  'Build', 'codex', 'fixture', 'project', 1, 'running'
from unnest(array[6, 7, 8]) n;
delete from internal.bot_session_events;

update public.agent_runs set status = 'error', finished_at = now() where id = pg_temp.id(806);
update public.agent_jobs set status = 'error', finished_at = now() where id = pg_temp.id(506);
update public.sessions set phase_status = 'rejected' where id = pg_temp.id(306);
select is(pg_temp.outbox(), array['run_failed:6'], 'a job that ends in error records an outbox row');
select is((pg_temp.drain()->>'notices')::integer, 1, 'the failure is announced once');
select is(pg_temp.events(6), array['review_ready:2', 'clarification_asked:3', 'run_failed:6'],
  'to the member who created the session');
select ok(not ('run_failed:6' = any(pg_temp.events(1))) and not ('run_failed:6' = any(pg_temp.events(2))),
  'not to other members, even those who can see it');
select ok((select m.body_md = 'The Build run of #6 "Session 6" failed and will not be retried automatically.'
    and m.payload = jsonb_build_object('code', 'session_event', 'event', 'run_failed',
      'session', jsonb_build_object('id', pg_temp.id(306), 'number', 6, 'title', 'Session 6',
        'path', '/w/bot-events-one/sessions/6'),
      'reason', 'run_error', 'run_id', pg_temp.id(806), 'job_id', pg_temp.id(506),
      'stage', jsonb_build_object('slug', 'build', 'name', 'Build'))
    and m.request_id = internal.bot_session_event_request_id(pg_temp.id(706), 'run_failed',
      'run:' || pg_temp.id(806)::text)
    from pg_temp.notice(6, 'run_failed', 6) m),
  'the failure notice names the run');

update public.agent_runs set status = 'error', finished_at = now() where id = pg_temp.id(807);
update public.agent_jobs set status = 'error', finished_at = now() where id = pg_temp.id(507);
update public.sessions set phase_status = 'rejected' where id = pg_temp.id(307);
select is((pg_temp.drain()->>'notices')::integer, 0, 'a creator who cannot see the session is not told');

-- Budget exhaustion in the same transaction as the job failure: one notice.
update public.agent_runs set status = 'error', finished_at = now() where id = pg_temp.id(808);
update public.agent_jobs set status = 'error', finished_at = now() where id = pg_temp.id(508);
update public.sessions set phase_status = 'rejected', execution_exhausted_at = now(),
  execution_exhaustion_code = 'spend' where id = pg_temp.id(308);
select is(pg_temp.outbox(), array['run_failed:8', 'run_failed:8'], 'the failure and the exhaustion both record a row');
select is((pg_temp.drain()->>'notices')::integer, 1, 'but the creator gets one notice for the run');
select ok((select m.body_md = '#8 "Session 8" stopped: its execution budget is exhausted, so nothing is retried automatically.'
    and m.payload->>'reason' = 'budget_exhausted' and m.payload->>'exhaustion_code' = 'spend'
    and m.payload->>'run_id' = pg_temp.id(808)::text
    from pg_temp.notice(1, 'run_failed', 8) m),
  'saying the budget is exhausted');
-- An exhaustion while the latest run succeeded does not stop the session.
update public.sessions set execution_exhausted_at = now(), execution_exhaustion_code = 'tokens'
where id = pg_temp.id(302);
select is((pg_temp.drain()->>'notices')::integer, 0, 'an exhaustion with no failed run announces nothing');

-- ===========================================================================
-- session_done: the creator, while the session stays approved
-- ===========================================================================
update public.sessions set phase_status = 'approved' where id = pg_temp.id(309);
select is(pg_temp.outbox(), array['session_done:9'], 'final approval records an outbox row');
select is((pg_temp.drain()->>'notices')::integer, 1, 'and the creator is told');
select ok((select m.body_md = '#9 "Session 9" was approved at its last stage and is done.'
    and m.payload = jsonb_build_object('code', 'session_event', 'event', 'session_done',
      'session', jsonb_build_object('id', pg_temp.id(309), 'number', 9, 'title', 'Session 9',
        'path', '/w/bot-events-one/sessions/9'))
    from pg_temp.notice(1, 'session_done', 9) m),
  'in one sentence');
update public.sessions set phase_status = 'approved' where id = pg_temp.id(310);
update public.sessions set phase_status = 'rejected' where id = pg_temp.id(310);
select is((pg_temp.drain()->>'notices')::integer, 0, 'a session reopened before the drain is not announced as done');

-- ===========================================================================
-- The per-bot cap
-- ===========================================================================
-- 100 session notices older than a day do not count. Member 2's bot already
-- has 2 recent ones; 97 more plus the next one reach the cap, and the event
-- after it is dropped for that bot only.
insert into public.bot_messages(bot_id, workspace_id, sequence, request_id, author, kind, body_md, payload, created_at)
select pg_temp.id(702), pg_temp.id(101), b.last_message_sequence + n, gen_random_uuid(), 'system', 'notice', 'Old',
  jsonb_build_object('code', 'session_event', 'event', 'session_done', 'session', '{"number":0}'::jsonb), now() - interval '25 hours'
from public.bots b cross join generate_series(1, 100) n where b.id = pg_temp.id(702);
update public.bots set last_message_sequence = last_message_sequence + 100 where id = pg_temp.id(702);
select internal.append_bot_message(b, null, gen_random_uuid(), 'system', 'notice', 'Recent',
  jsonb_build_object('code', 'session_event', 'event', 'session_done', 'session', '{"number":0}'::jsonb))
from public.bots b cross join generate_series(1, 97) n where b.id = pg_temp.id(702);
-- #11 by member 2: done (the 100th recent notice), then a review (the 101st).
update public.sessions set phase_status = 'approved' where id = pg_temp.id(311);
select is((pg_temp.drain()->>'notices')::integer, 1, 'below the cap a notice is appended');
select is((select count(*)::integer from public.bot_messages where bot_id = pg_temp.id(702)
    and payload->>'code' = 'session_event' and created_at > clock_timestamp() - interval '24 hours'), 100,
  'that was the 100th in a rolling day');
insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
values (pg_temp.id(411), pg_temp.id(101), pg_temp.id(311), pg_temp.id(212), 'build', 1, to_jsonb('Eleven'::text));
select pg_temp.enter_review(311, 411);
select is((pg_temp.drain()->>'notices')::integer, 2, 'the next review reaches the others');
select ok(pg_temp.events(1) @> array['review_ready:11'] and pg_temp.events(6) @> array['review_ready:11']
    and not ('review_ready:11' = any(pg_temp.events(2))),
  'but is dropped for the bot at its cap, not queued');
select is(pg_temp.outbox(), '{}'::text[], 'nothing waits in the outbox');

-- ===========================================================================
-- Real session RPCs: review, approval and failure
-- ===========================================================================
-- The seeded workspace and owner (c1b2c3d4-...0001), with a one-stage pipeline.
insert into public.bots(id, workspace_id, owner_member_id, is_default)
values (pg_temp.id(790), 'b1b2c3d4-0001-4000-8000-000000000001', 'c1b2c3d4-0001-4000-8000-000000000001', true)
on conflict (workspace_id, owner_member_id) where is_default do nothing;
create temp table seeded_bot as
select b.id from public.bots b
where b.workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
  and b.owner_member_id = 'c1b2c3d4-0001-4000-8000-000000000001' and b.is_default;
create temp table rpc_pipeline as with inserted as (
  insert into public.pipelines(workspace_id, name) values ('b1b2c3d4-0001-4000-8000-000000000001', 'Bot events RPC')
  returning id
) select id from inserted;
insert into public.pipeline_stages(pipeline_id, workspace_id, position, slug, name, prompt_template_md)
select id, 'b1b2c3d4-0001-4000-8000-000000000001'::uuid, 1, 'evt-only', 'Only', 'Only' from rpc_pipeline;
create function pg_temp.started(title text) returns table(session_id uuid, job_id uuid, run_id uuid, stage_id uuid)
language plpgsql as $$
declare fixture record; expected_stage uuid;
begin
  select * into fixture from public.create_session_with_first_job(
    'b1b2c3d4-0001-4000-8000-000000000001', 'c1b2c3d4-0001-4000-8000-000000000001',
    title, 'Bot events fixture', 'codex', 'gpt-5.5', null, null, null, (select id from rpc_pipeline));
  update public.agent_jobs set git_continuity_release_revision = (select revision from public.get_git_continuity_release_state()),
    status = 'running', attempt_count = 1 where id = fixture.job_id;
  select s.current_stage_id into expected_stage from public.sessions s where s.id = fixture.session_id;
  perform public.start_session_job_attempt(fixture.job_id, 1, expected_stage, 0, 'codex', 'gpt-5.5', 'project');
  return query select fixture.session_id, fixture.job_id, fixture.run_id, expected_stage;
end;
$$;
create function pg_temp.seeded_events() returns text[] language sql as $$
  select coalesce(array_agg((m.payload->>'event') || ':' || (m.payload->'session'->>'title') order by m.sequence), '{}')
  from public.bot_messages m where m.bot_id = (select id from seeded_bot) and m.payload->>'code' = 'session_event'
    and m.payload->'session'->>'title' like 'Bot events RPC%'
$$;
set local "request.jwt.claim.role" = 'service_role';

create temp table reviewed as select * from pg_temp.started('Bot events RPC review');
select ok(public.publish_session_job_attempt((select job_id from reviewed), 1, (select run_id from reviewed), 0,
  'Review me'), 'publish_session_job_attempt succeeds with the outbox trigger installed');
select is((select phase_status::text from public.sessions where id = (select session_id from reviewed)),
  'awaiting_review', 'the session is in review');
select ok((pg_temp.drain()->>'notices')::integer >= 1, 'the drain appends the review notice');
select is(pg_temp.seeded_events(), array['review_ready:Bot events RPC review'],
  'the seeded owner hears about the review the RPC opened');

create temp table approved as
select a.* from reviewed r cross join lateral public.approve_session_stage(r.session_id,
  'b1b2c3d4-0001-4000-8000-000000000001', r.stage_id,
  (select id from public.session_artifacts where session_id = r.session_id and version = 1), 1,
  'c1b2c3d4-0001-4000-8000-000000000001', 'codex', 'gpt-5.5', 'project',
  (select artifact_review_revision from public.sessions where id = r.session_id)) a;
select is((select phase_status::text from approved), 'approved', 'approve_session_stage finishes the session');
select ok((pg_temp.drain()->>'notices')::integer >= 1, 'the drain appends the done notice');
select is(pg_temp.seeded_events(),
  array['review_ready:Bot events RPC review', 'session_done:Bot events RPC review'],
  'the creator hears that the session is done');
select ok((select m.payload->>'approval_receipt_id' = (select r.id::text from public.session_stage_approval_receipts r
      where r.session_id = (select session_id from reviewed) order by r.approval_number desc limit 1)
    from public.bot_messages m where m.bot_id = (select id from seeded_bot) and m.payload->>'event' = 'session_done'
      and m.payload->'session'->>'title' = 'Bot events RPC review'),
  'naming the final approval receipt');

create temp table failing as select * from pg_temp.started('Bot events RPC failure');
select is(public.fail_session_job_attempt((select job_id from failing), 1, 'boom', false, 0,
  (select run_id from failing)), 'error', 'fail_session_job_attempt ends the job without a retry');
select ok((pg_temp.drain()->>'notices')::integer >= 1, 'the drain appends the failure notice');
select ok('run_failed:Bot events RPC failure' = any(pg_temp.seeded_events()),
  'the creator hears that the run failed');
select ok((select m.payload->>'run_id' = (select run_id::text from failing)
    from public.bot_messages m where m.bot_id = (select id from seeded_bot) and m.payload->>'event' = 'run_failed'
      and m.payload->'session'->>'title' = 'Bot events RPC failure'),
  'naming the failed run');
reset "request.jwt.claim.role";

-- ===========================================================================
-- Unread: mark_bot_read and my_bot_unread
-- ===========================================================================
-- Member 1's bot: 6 session notices so far (sequences 1-6). Add the owner's message, a tool
-- step, a card resolution notice, a card and a final answer.
select pg_temp.login(1);
set local role authenticated;
select ok((public.post_bot_message(pg_temp.id(701), 'Hello', gen_random_uuid())).id is not null,
  'fixture: the owner posts a message');
reset role;
select internal.append_bot_message(b, t.id, gen_random_uuid(), 'bot', 'tool_step', 'Listed sessions', '{"step":0}')
from public.bots b join public.bot_turns t on t.bot_id = b.id and t.status = 'queued' where b.id = pg_temp.id(701);
select internal.append_bot_message(b, null, gen_random_uuid(), 'system', 'notice', 'Confirmed.',
  '{"code":"card_resolved"}') from public.bots b where b.id = pg_temp.id(701);
select internal.append_bot_message(b, t.id, gen_random_uuid(), 'bot', 'card', 'Approve.', '{"card":"session_action"}')
from public.bots b join public.bot_turns t on t.bot_id = b.id and t.status = 'queued' where b.id = pg_temp.id(701);
select internal.append_bot_message(b, t.id, gen_random_uuid(), 'bot', 'message', 'Done.', '{"final":true}')
from public.bots b join public.bot_turns t on t.bot_id = b.id and t.status = 'queued' where b.id = pg_temp.id(701);

select pg_temp.login(1);
set local role authenticated;
select results_eq($$select bot_id, last_read_sequence, unread from public.my_bot_unread('b0740000-0000-4000-8000-000000000101')$$,
  $$values ('b0740000-0000-4000-8000-000000000701'::uuid, 0, 8)$$,
  'unread counts session notices, cards and final answers, not the owner''s message, tool steps or resolutions');
select is(public.mark_bot_read(pg_temp.id(701), 3), '{"last_read_sequence":3,"unread":5}'::jsonb,
  'marking read moves the marker and returns what is left');
select is(public.mark_bot_read(pg_temp.id(701), 1), '{"last_read_sequence":3,"unread":5}'::jsonb,
  'it never moves backwards');
select is(public.mark_bot_read(pg_temp.id(701), 100000),
  jsonb_build_object('last_read_sequence', (select last_message_sequence from public.bots where id = pg_temp.id(701)),
    'unread', 0), 'and never past the latest message');
select throws_ok($$select public.mark_bot_read('b0740000-0000-4000-8000-000000000701', -1)$$, '22023',
  'A non-negative sequence is required.', 'a negative sequence is invalid');
select throws_ok($$select public.mark_bot_read('b0740000-0000-4000-8000-000000000702', 1)$$, '42501',
  'Bot is unavailable.', 'nobody else''s bot can be marked read');
select throws_ok($$select public.mark_bot_read('b0740000-0000-4000-8000-000000000799', 1)$$, '42501',
  'Bot is unavailable.', 'a missing bot reads the same');
reset role;

select pg_temp.login(2);
set local role authenticated;
select results_eq($$select bot_id, unread from public.my_bot_unread('b0740000-0000-4000-8000-000000000101')$$,
  $$values ('b0740000-0000-4000-8000-000000000702'::uuid, 100)$$,
  'another member sees only their own bot, counted up to 100');
select is((select count(*)::integer from public.bot_messages where bot_id = pg_temp.id(701)), 0,
  'and cannot read the owner''s notices (RLS)');
select is((select count(*)::integer from public.bots where id = pg_temp.id(701)), 0, 'or the owner''s bot');
select is((select count(*)::integer from public.my_bot_unread(pg_temp.id(102))), 0,
  'and has no bot in a workspace they do not belong to');
reset role;

select pg_temp.login(5);
set local role authenticated;
select is((select count(*)::integer from public.my_bot_unread(pg_temp.id(101))), 0, 'an inactive member has no count');
select throws_ok($$select public.mark_bot_read('b0740000-0000-4000-8000-000000000705', 1)$$, '42501',
  'Bot is unavailable.', 'and cannot mark their old bot read');
reset role;

select pg_temp.login(4);
set local role authenticated;
select ok((public.mark_bot_read(pg_temp.id(704), 0)->>'last_read_sequence') is not null,
  'an archived bot can still be marked read');
reset role;

select set_config('request.jwt.claim.sub', '', true);
set local role authenticated;
select throws_ok($$select public.mark_bot_read('b0740000-0000-4000-8000-000000000701', 1)$$, '42501',
  'Bot is unavailable.', 'a caller without a user is refused');
reset role;

select * from finish();
rollback;
