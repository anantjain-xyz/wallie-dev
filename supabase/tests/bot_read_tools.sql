-- Bot read tools (migration 20261220203700_bot_read_tools,
-- docs/architecture/bots.md): the owner's Inbox, artifacts, runs and session
-- conversation, each read as the bot's owner under the turn lease. Covers the
-- happy paths, invisibility of inaccessible sessions, lease loss (PT409),
-- revoked owners (42501), bounds and has_more, body caps, and grants.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('b0720000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
\ir fixtures/bot_login.psql

-- W1 (101): 1 owner, 3 member, 5 member (deactivated later). W2 (102): 4 owner.
insert into auth.users(id, email)
select pg_temp.id(n), 'bot-tools-' || n || '@example.test' from generate_series(1, 5) n;
insert into public.workspaces(id, slug, name) values
  (pg_temp.id(101), 'bot-tools-one', 'Bot tools one'),
  (pg_temp.id(102), 'bot-tools-two', 'Bot tools two');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active, full_name) values
  (pg_temp.id(1), pg_temp.id(101), pg_temp.id(1), 'human', 'owner', true, 'Owner One'),
  (pg_temp.id(3), pg_temp.id(101), pg_temp.id(3), 'human', 'member', true, 'Member Three'),
  (pg_temp.id(4), pg_temp.id(102), pg_temp.id(4), 'human', 'owner', true, null),
  (pg_temp.id(5), pg_temp.id(101), pg_temp.id(5), 'human', 'member', true, null);

-- W1 gets a second factory that members 3 and 5 cannot access.
set local role service_role;
select lives_ok($$select public.create_factory('b0720000-0000-4000-8000-000000000101',
  'b0720000-0000-4000-8000-000000000001', 'Payments', 'payments')$$, 'fixture: a second factory');
reset role;
create temp table fixture_factories as
select factory.slug, factory.id, factory.workspace_id from public.factories factory
where factory.workspace_id in (pg_temp.id(101), pg_temp.id(102));
grant select on fixture_factories to authenticated, service_role;
create function pg_temp.factory(ws integer, slug text) returns uuid language sql stable as $$
  select id from fixture_factories where workspace_id = pg_temp.id(ws) and fixture_factories.slug = $2
$$;

select pg_temp.as_service();
insert into public.pipelines(id, workspace_id, factory_id, name) values
  (pg_temp.id(201), pg_temp.id(101), pg_temp.factory(101, 'default'), 'Default pipeline'),
  (pg_temp.id(202), pg_temp.id(101), pg_temp.factory(101, 'payments'), 'Payments pipeline'),
  (pg_temp.id(203), pg_temp.id(102), pg_temp.factory(102, 'default'), 'Foreign pipeline');
-- plan: owners and admins approve (no approver list). build: anyone approves.
insert into public.pipeline_stages(id, workspace_id, pipeline_id, position, slug, name, anyone_can_approve) values
  (pg_temp.id(211), pg_temp.id(101), pg_temp.id(201), 1, 'plan', 'Plan', false),
  (pg_temp.id(214), pg_temp.id(101), pg_temp.id(201), 2, 'build', 'Build', true),
  (pg_temp.id(212), pg_temp.id(101), pg_temp.id(202), 1, 'plan', 'Plan', true),
  (pg_temp.id(213), pg_temp.id(102), pg_temp.id(203), 1, 'plan', 'Plan', true);

-- W1 sessions: #1 default plan (review), #2 payments plan (review), #3 default
-- archived (review), #5 default build (review), #6 default plan (pending
-- clarification), #8 default with no artifacts; W2 #1 (review).
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id,
  phase_status, archived_at) values
  (pg_temp.id(301), pg_temp.id(101), pg_temp.factory(101, 'default'), 1, 'Alpha login fix', 'Fix the alpha login flow',
    pg_temp.id(201), pg_temp.id(211), 'in_progress', null),
  (pg_temp.id(302), pg_temp.id(101), pg_temp.factory(101, 'payments'), 2, 'Payments secret', 'Rotate keys',
    pg_temp.id(202), pg_temp.id(212), 'in_progress', null),
  (pg_temp.id(303), pg_temp.id(101), pg_temp.factory(101, 'default'), 3, 'Archived beta', 'Old work',
    pg_temp.id(201), pg_temp.id(211), 'in_progress', now()),
  (pg_temp.id(305), pg_temp.id(101), pg_temp.factory(101, 'default'), 5, 'Build five', 'Build it',
    pg_temp.id(201), pg_temp.id(214), 'in_progress', null),
  (pg_temp.id(306), pg_temp.id(101), pg_temp.factory(101, 'default'), 6, 'Question six', 'Ask me',
    pg_temp.id(201), pg_temp.id(211), 'in_progress', null),
  (pg_temp.id(308), pg_temp.id(101), pg_temp.factory(101, 'default'), 8, 'Empty eight', 'Nothing yet',
    pg_temp.id(201), pg_temp.id(211), 'in_progress', null),
  (pg_temp.id(311), pg_temp.id(102), pg_temp.factory(102, 'default'), 1, 'Foreign alpha', 'Elsewhere',
    pg_temp.id(203), pg_temp.id(213), 'in_progress', null);
-- A benchmark session in review in the default factory: hidden by RLS.
reset role;
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id,
  phase_status, execution_purpose)
values (pg_temp.id(309), pg_temp.id(101), pg_temp.factory(101, 'default'), -9, 'Benchmark nine', 'Trial',
  pg_temp.id(201), pg_temp.id(214), 'in_progress', 'benchmark');
select pg_temp.as_service();
insert into public.session_selected_stages(session_id, workspace_id, stage_id)
select s.id, s.workspace_id, s.current_stage_id from public.sessions s
where s.id in (pg_temp.id(301), pg_temp.id(302), pg_temp.id(303), pg_temp.id(305), pg_temp.id(306),
  pg_temp.id(309), pg_temp.id(311))
on conflict do nothing;
insert into public.session_selected_stages(session_id, workspace_id, stage_id)
values (pg_temp.id(301), pg_temp.id(101), pg_temp.id(214)) on conflict do nothing;

-- Artifacts. #1 plan v1 (changes requested), plan v2 (current, long body
-- with quotes and newlines), build v1. Others one current artifact each.
insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json, created_at)
values
  (pg_temp.id(401), pg_temp.id(101), pg_temp.id(301), pg_temp.id(211), 'plan', 1, to_jsonb('# Plan v1'::text),
    '2026-12-01 01:00Z'),
  (pg_temp.id(402), pg_temp.id(101), pg_temp.id(301), pg_temp.id(211), 'plan', 2,
    to_jsonb('# Plan v2' || E'\n' || repeat(E'Step "quoted"\n', 1500)), '2026-12-01 03:00Z'),
  (pg_temp.id(403), pg_temp.id(101), pg_temp.id(301), pg_temp.id(214), 'build', 1, to_jsonb('# Build v1'::text),
    '2026-12-01 02:00Z'),
  (pg_temp.id(404), pg_temp.id(101), pg_temp.id(302), pg_temp.id(212), 'plan', 1, to_jsonb('Payments plan'::text),
    '2026-12-02 00:00Z'),
  (pg_temp.id(405), pg_temp.id(101), pg_temp.id(303), pg_temp.id(211), 'plan', 1, to_jsonb('Archived plan'::text),
    '2026-12-03 00:00Z'),
  (pg_temp.id(406), pg_temp.id(101), pg_temp.id(305), pg_temp.id(214), 'build', 1, to_jsonb('Build five'::text),
    '2026-12-05 00:00Z'),
  (pg_temp.id(407), pg_temp.id(101), pg_temp.id(306), pg_temp.id(211), 'plan', 1, to_jsonb('Question plan'::text),
    '2026-12-06 00:00Z'),
  (pg_temp.id(409), pg_temp.id(101), pg_temp.id(309), pg_temp.id(214), 'build', 1, to_jsonb('Benchmark'::text),
    '2026-12-09 00:00Z'),
  (pg_temp.id(411), pg_temp.id(102), pg_temp.id(311), pg_temp.id(213), 'plan', 1, to_jsonb('Foreign plan'::text),
    '2026-12-10 00:00Z');
update public.sessions s set phase_status = 'awaiting_review', current_artifact_id = a.id,
  current_artifact_version = a.version, artifact_review_revision = 1
from (values (301, 402), (302, 404), (303, 405), (305, 406), (306, 407), (309, 409), (311, 411)) pair(s_n, a_n)
join public.session_artifacts a on a.id = pg_temp.id(pair.a_n)
where s.id = pg_temp.id(pair.s_n);
update public.sessions set current_stage_id = pg_temp.id(211) where id = pg_temp.id(301);

-- Review history, a pending clarification on #6 and an answered one on #1,
-- conversation messages and runs. Written in replica mode: these rows are
-- normally produced by RPCs whose preconditions this fixture skips.
-- A clarification targets the specification stage, which in production needs a
-- pinned definition; this fixture keeps live stages instead (as
-- automatic_ci_repair.sql does). Rolled back with the test.
alter table public.sessions drop constraint specification_requires_pinned_definition;
set local session_replication_role = replica;
update public.sessions set specification_stage_id = pg_temp.id(211) where id in (pg_temp.id(306), pg_temp.id(301));
insert into public.artifact_feedback_batches(id, workspace_id, session_id, requested_by_member_id, actor_label, request_id,
  artifact_id, stage_id, artifact_version, review_revision, selected_thread_ids, whole_stage_feedback,
  rendered_feedback_text, rejection_count, job_created)
values (pg_temp.id(501), pg_temp.id(101), pg_temp.id(301), pg_temp.id(1), 'Owner One', gen_random_uuid(),
  pg_temp.id(401), pg_temp.id(211), 1, 0, '{}', 'Tighten the plan', 'Tighten the plan', 1, true);
insert into public.session_specification_clarifications(id, workspace_id, factory_id, session_id, stage_id, artifact_id,
  artifact_version, run_id, attempt_count, ordinal, question, status, created_at)
values (pg_temp.id(601), pg_temp.id(101), pg_temp.factory(101, 'default'), pg_temp.id(306), pg_temp.id(211),
  pg_temp.id(407), 1, gen_random_uuid(), 1, 1, 'Which database? ' || repeat('q', 500), 'pending', '2026-12-06 01:00Z');
insert into public.session_conversation_messages(session_id, workspace_id, factory_id, sequence, kind, author_kind,
  author_label, originating_member_id, body_md, created_at)
select pg_temp.id(301), pg_temp.id(101), pg_temp.factory(101, 'default'), 100 + n, 'message', 'user', 'Owner One',
  pg_temp.id(1), 'Follow-up ' || n || ' ' || repeat('x', 1500), '2026-12-01 04:00Z'::timestamptz + n * interval '1 minute'
from generate_series(1, 30) n;
insert into public.session_conversation_messages(session_id, workspace_id, factory_id, sequence, kind, author_kind,
  author_label, body_md, created_at)
values (pg_temp.id(306), pg_temp.id(101), pg_temp.factory(101, 'default'), 50, 'system', 'system', 'Wallie',
  'Waiting on a clarification', '2026-12-06 01:00Z');
set local session_replication_role = origin;

insert into public.agent_jobs(id, workspace_id, session_id, stage_id, stage_slug, trigger_type, status, is_repair,
  attempt_count, finished_at)
values
  (pg_temp.id(701), pg_temp.id(101), pg_temp.id(301), pg_temp.id(211), 'plan', 'assignment', 'error', false, 1,
    '2026-12-01 01:30Z'),
  (pg_temp.id(702), pg_temp.id(101), pg_temp.id(301), pg_temp.id(211), 'plan', 'manual_retry', 'error', true, 1,
    '2026-12-01 02:30Z');
insert into public.agent_runs(id, workspace_id, session_id, agent_job_id, run_type, model_provider, model_name, status,
  stage_slug, stage_name, created_at, started_at, finished_at, input_tokens, output_tokens, total_cost_usd,
  token_provenance, cost_provenance)
values
  (pg_temp.id(801), pg_temp.id(101), pg_temp.id(301), null, 'code', 'codex', 'fixture', 'success', 'plan', 'Plan',
    '2026-12-01 00:00Z', '2026-12-01 00:00Z', '2026-12-01 00:02Z', 100, 50, 0.5, 'measured', 'measured'),
  (pg_temp.id(802), pg_temp.id(101), pg_temp.id(301), pg_temp.id(701), 'code', 'codex', 'fixture', 'error', 'plan', 'Plan',
    '2026-12-01 01:00Z', '2026-12-01 01:00Z', '2026-12-01 01:30Z', null, null, null, 'unavailable', 'unavailable'),
  (pg_temp.id(803), pg_temp.id(101), pg_temp.id(301), pg_temp.id(702), 'code', 'codex', 'fixture', 'error', 'plan', 'Plan',
    '2026-12-01 02:00Z', '2026-12-01 02:00Z', null, null, null, null, 'unavailable', 'unavailable'),
  (pg_temp.id(804), pg_temp.id(101), pg_temp.id(302), null, 'code', 'codex', 'fixture', 'success', 'plan', 'Plan',
    '2026-12-02 00:00Z', null, null, null, null, null, 'unavailable', 'unavailable');
insert into public.agent_run_messages(workspace_id, agent_run_id, kind, message_md) values
  (pg_temp.id(101), pg_temp.id(802), 'run_failure', '{"version":1,"category":"timeout","code":"timeout"}'),
  (pg_temp.id(101), pg_temp.id(802), 'worker_error', 'provider said: sk-or-v1-leaked-diagnostic'),
  (pg_temp.id(101), pg_temp.id(803), 'run_failure', 'not json at all');

-- Bots and claimed turns.
create temp table claims(label text primary key, turn_id uuid, bot_id uuid, workspace_id uuid, owner_member_id uuid,
  wake_reason public.bot_turn_wake_reason, attempt_count integer, attempt_id uuid, lease_id uuid,
  lease_expires_at timestamptz, deadline_at timestamptz);
grant all on claims to service_role;
create function pg_temp.post_and_claim(n integer, ws integer, label text) returns void language plpgsql as $$
begin
  perform pg_temp.login(n);
  set local role authenticated;
  perform public.post_bot_message((public.ensure_my_bot(pg_temp.id(ws))).id, 'Hello', gen_random_uuid());
  reset role;
  perform pg_temp.as_service();
  set local role service_role;
  insert into claims select label, * from public.claim_bot_turn();
  reset role;
end;
$$;
select pg_temp.post_and_claim(3, 101, 'member');
select pg_temp.post_and_claim(1, 101, 'owner');
select pg_temp.post_and_claim(4, 102, 'foreign');
select pg_temp.post_and_claim(5, 101, 'revoked');
select is((select count(*)::integer from claims where turn_id is not null), 4, 'fixture: each bot has a claimed turn');

create function pg_temp.inbox(label text, kind text default null, factory_slug text default null,
  page_limit integer default 10) returns jsonb language sql as $$
  select public.list_bot_owner_inbox(c.turn_id, c.attempt_id, c.lease_id, kind, factory_slug, page_limit)
  from claims c where c.label = $1
$$;
create function pg_temp.inbox_items(page jsonb) returns text[] language sql immutable as $$
  select coalesce(array_agg((item.value->>'kind') || ':' || (item.value->'session'->>'number')
    order by item.ordinality), '{}')
  from jsonb_array_elements(page->'items') with ordinality item(value, ordinality)
$$;
create function pg_temp.artifact(label text, session_number integer default null, session_id uuid default null,
  stage_slug text default null, version integer default null) returns jsonb language sql as $$
  select public.get_bot_owner_artifact(c.turn_id, c.attempt_id, c.lease_id, session_number, session_id, stage_slug, version)
  from claims c where c.label = $1
$$;
create function pg_temp.runs(label text, session_number integer default null, session_id uuid default null,
  stage_slug text default null, page_limit integer default 10) returns jsonb language sql as $$
  select public.list_bot_owner_session_runs(c.turn_id, c.attempt_id, c.lease_id, session_number, session_id,
    stage_slug, page_limit)
  from claims c where c.label = $1
$$;
create function pg_temp.conversation(label text, session_number integer default null, session_id uuid default null,
  page_limit integer default 15, before_sequence integer default null) returns jsonb language sql as $$
  select public.get_bot_owner_session_conversation(c.turn_id, c.attempt_id, c.lease_id, session_number, session_id,
    page_limit, before_sequence)
  from claims c where c.label = $1
$$;

-- ===========================================================================
-- Grants
-- ===========================================================================
select ok(bool_and(has_function_privilege('service_role', signature, 'EXECUTE')
    and not has_function_privilege('authenticated', signature, 'EXECUTE')
    and not has_function_privilege('anon', signature, 'EXECUTE')
    and not has_function_privilege('public', signature, 'EXECUTE')),
  'the read tool RPCs are executable only by the service role')
from unnest(array[
  'public.list_bot_owner_inbox(uuid,uuid,uuid,text,text,integer)',
  'public.get_bot_owner_artifact(uuid,uuid,uuid,integer,uuid,text,integer)',
  'public.list_bot_owner_session_runs(uuid,uuid,uuid,integer,uuid,text,integer)',
  'public.get_bot_owner_session_conversation(uuid,uuid,uuid,integer,uuid,integer,integer)'
]::regprocedure[]) signature;
select ok(bool_and(not has_function_privilege(role, signature, 'EXECUTE')),
  'the read tools'' internal helpers are not callable by API roles')
from unnest(array['authenticated', 'anon', 'service_role']) role
cross join unnest(array[
  'internal.bot_owner_session(public.workspace_members,integer,uuid)',
  'internal.bot_session_reference(public.sessions)',
  'internal.bot_artifact_decision(public.sessions,uuid)',
  'internal.bot_fit_json_text(text,integer)'
]::regprocedure[]) signature;
select ok(bool_and(proc.prosecdef and proc.proconfig @> array['search_path=""']),
  'the read tool RPCs are security definer with a pinned search_path')
from pg_proc proc
where proc.oid in ('public.list_bot_owner_inbox(uuid,uuid,uuid,text,text,integer)'::regprocedure,
  'public.get_bot_owner_artifact(uuid,uuid,uuid,integer,uuid,text,integer)'::regprocedure,
  'public.list_bot_owner_session_runs(uuid,uuid,uuid,integer,uuid,text,integer)'::regprocedure,
  'public.get_bot_owner_session_conversation(uuid,uuid,uuid,integer,uuid,integer,integer)'::regprocedure);
create temp table member_call as
select format($$select public.list_bot_owner_inbox(%L, %L, %L)$$, turn_id, attempt_id, lease_id) as statement
from claims where label = 'owner';
grant select on member_call to authenticated;
select pg_temp.login(1);
set local role authenticated;
select throws_ok((select statement from member_call), '42501', null,
  'a signed-in member cannot call a read tool RPC');
reset role;

-- ===========================================================================
-- Inbox
-- ===========================================================================
select pg_temp.as_service();
set local role service_role;
select is(pg_temp.inbox_items(pg_temp.inbox('member')), array['clarification:6', 'review:5'],
  'a member sees a pending clarification and reviews they may approve, newest first');
select is(pg_temp.inbox('member')->'counts', '{"review":1,"clarification":1}'::jsonb, 'with the Inbox counts');
select is(pg_temp.inbox_items(pg_temp.inbox('owner')), array['clarification:6', 'review:5', 'review:2', 'review:1'],
  'the workspace owner also sees owner-approved and payments reviews; archived and benchmark sessions are hidden');
select is(pg_temp.inbox_items(pg_temp.inbox('foreign')), array['review:1'], 'another workspace sees only its own');
select ok((select item @> jsonb_build_object('kind', 'clarification',
      'session', jsonb_build_object('number', 6, 'title', 'Question six', 'path', '/w/bot-tools-one/sessions/6'),
      'factory', jsonb_build_object('slug', 'default'), 'stage', jsonb_build_object('slug', 'plan', 'name', 'Plan'),
      'artifact_version', 1, 'source', 'Wallie', 'has_blocking_feedback', false)
    and length(item->>'question') = 300 and item->>'question' like 'Which database?%'
    from jsonb_array_elements(pg_temp.inbox('member')->'items') item where item->>'kind' = 'clarification'),
  'an item names the session, path, factory, stage and the capped question');
select is(pg_temp.inbox_items(pg_temp.inbox('owner', kind => 'clarification')), array['clarification:6'],
  'the kind filter');
select is(pg_temp.inbox('owner', kind => 'clarification')->'counts', '{"review":3,"clarification":1}'::jsonb,
  'counts ignore the kind filter, as in the Inbox');
select is(pg_temp.inbox_items(pg_temp.inbox('owner', factory_slug => 'payments')), array['review:2'],
  'the factory filter');
select is(pg_temp.inbox_items(pg_temp.inbox('member', factory_slug => 'payments')), '{}'::text[],
  'an inaccessible factory shows nothing');
select ok((select pg_temp.inbox_items(page) = array['clarification:6', 'review:5'] and (page->>'has_more')::boolean
    from (select pg_temp.inbox('owner', page_limit => 2) as page) p),
  'the limit bounds the page and has_more reports more');
select ok(not (pg_temp.inbox('owner')->>'has_more')::boolean, 'a complete page has no more');
select throws_ok($$select pg_temp.inbox('member', kind => 'failed')$$, '22023', null, 'an unknown kind is refused');
reset role;

-- The bot's Inbox matches the app's Inbox for the same member.
select pg_temp.login(1);
set local role authenticated;
create temp table app_inbox as
select factory.slug, public.get_factory_inbox(pg_temp.id(101), factory.id) as page
from public.factories factory where factory.workspace_id = pg_temp.id(101);
reset role;
-- The app's Inbox also lists benchmark sessions (factory_live_review_targets has
-- no execution_purpose filter); RLS hides them, so the bot leaves them out.
select is(pg_temp.inbox('owner')->'counts',
  jsonb_build_object(
    'review', (select sum((page->'counts'->>'review')::integer) from app_inbox)
      - (select count(*) from app_inbox, jsonb_array_elements(page->'items') item
        where (item->>'sessionNumber')::integer < 0),
    'clarification', (select sum((page->'counts'->>'clarification')::integer) from app_inbox)),
  'the owner''s counts equal the app Inbox counts over their factories, less benchmark sessions');

-- ===========================================================================
-- Artifacts
-- ===========================================================================
select pg_temp.as_service();
set local role service_role;
create temp table artifact_default as select pg_temp.artifact('member', 1) as result;
select ok((select result->'artifact' @> '{"stage":{"slug":"plan","name":"Plan"},"version":2,"is_current":true,
    "decision":"awaiting_review","truncated":true}'::jsonb from artifact_default),
  'by default the latest version of the current stage, awaiting review');
select ok((select length(to_jsonb(result->'artifact'->>'body_md')::text) <= 7000
    and (result->'artifact'->>'body_md') like '# Plan v2%'
    and (result->'artifact'->>'body_chars')::integer = length('# Plan v2' || E'\n' || repeat(E'Step "quoted"\n', 1500))
    and length(result::text) < 12000
    from artifact_default),
  'a long body is cut so its JSON fits, with its full length; the whole result fits the tool limit');
select is((select result->'stages' from artifact_default),
  '[{"slug":"plan","name":"Plan","versions":2,"latest_version":2,"latest_created_at":"2026-12-01T03:00:00+00:00"},
    {"slug":"build","name":"Build","versions":1,"latest_version":1,"latest_created_at":"2026-12-01T02:00:00+00:00"}]'::jsonb,
  'the stages with artifacts, in pipeline order');
select is((select jsonb_path_query_array(result->'versions', '$[*].decision') from artifact_default),
  '["awaiting_review", "changes_requested"]'::jsonb, 'the versions of the stage, newest first, with decisions');
select ok((select result->'artifact' @> '{"version":1,"decision":"changes_requested","is_current":false,
    "body_md":"# Plan v1","truncated":false}'::jsonb
    from (select pg_temp.artifact('member', 1, version => 1) as result) r),
  'a named version');
select ok((select result->'artifact' @> '{"stage":{"slug":"build"},"version":1,"body_md":"# Build v1"}'::jsonb
    and jsonb_array_length(result->'versions') = 1
    from (select pg_temp.artifact('member', session_id => pg_temp.id(301), stage_slug => 'build') as result) r),
  'a named stage, by session id');
select ok((select result->'artifact' = 'null'::jsonb and result->'session'->>'number' = '1'
    from (select pg_temp.artifact('member', 1, stage_slug => 'plan', version => 9) as result) r),
  'a missing version of a visible session has a null artifact');
select ok((select result->'artifact' = 'null'::jsonb and result->'stages' = '[]'::jsonb
    from (select pg_temp.artifact('member', 8) as result) r),
  'a session without artifacts');
select is(pg_temp.artifact('member', 2), null, 'a session in an inaccessible factory is invisible');
select is(pg_temp.artifact('member', session_id => pg_temp.id(302)), null, 'also by id');
select is(pg_temp.artifact('member', 99), null, 'the same as a missing session');
select is(pg_temp.artifact('member', session_id => pg_temp.id(311)), null, 'another workspace''s session is invisible');
select is(pg_temp.artifact('owner', session_id => pg_temp.id(309)), null, 'a benchmark session is invisible');
select is(pg_temp.artifact('owner', 2)->'artifact'->>'body_md', 'Payments plan', 'the workspace owner reads it');
select throws_ok($$select pg_temp.artifact('member')$$, '22023', null, 'a session must be named');
select throws_ok($$select pg_temp.artifact('member', 1, version => 0)$$, '22023', null, 'a version is positive');
reset role;

-- A stage keeps its artifacts when its slug changes. #10 has plan v1, then plan
-- becomes spec, then spec v2. #11 has plan v1 without a stage id (older data)
-- and plan v2. #12 has only build v1 without a stage id.
select pg_temp.as_service();
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id,
  phase_status)
select pg_temp.id(310 + n), pg_temp.id(101), pg_temp.factory(101, 'default'), n, 'Renamed ' || n, 'Rename it',
  pg_temp.id(201), pg_temp.id(211), 'in_progress' from generate_series(10, 12) n;
insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json, created_at)
values
  (pg_temp.id(421), pg_temp.id(101), pg_temp.id(320), pg_temp.id(211), 'plan', 1, to_jsonb('Before rename'::text),
    '2026-12-11 01:00Z'),
  (pg_temp.id(423), pg_temp.id(101), pg_temp.id(321), null, 'plan', 1, to_jsonb('No stage id'::text),
    '2026-12-11 01:00Z'),
  (pg_temp.id(424), pg_temp.id(101), pg_temp.id(321), pg_temp.id(211), 'plan', 2, to_jsonb('With stage id'::text),
    '2026-12-11 02:00Z'),
  (pg_temp.id(425), pg_temp.id(101), pg_temp.id(322), null, 'build', 1, to_jsonb('Old build'::text),
    '2026-12-11 01:00Z');
update public.pipeline_stages set slug = 'spec', name = 'Spec' where id = pg_temp.id(211);
insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json, created_at)
values (pg_temp.id(422), pg_temp.id(101), pg_temp.id(320), pg_temp.id(211), 'spec', 2, to_jsonb('After rename'::text),
  '2026-12-11 02:00Z');
set local role service_role;
select is(pg_temp.artifact('member', 10)->'stages',
  '[{"slug":"spec","name":"Spec","versions":2,"latest_version":2,"latest_created_at":"2026-12-11T02:00:00+00:00"}]'::jsonb,
  'a renamed stage is listed once, with all its versions');
select is(jsonb_path_query_array(pg_temp.artifact('member', 10)->'versions', '$[*].version'), '[2, 1]'::jsonb,
  'the versions from before and after a rename are listed together');
select ok(pg_temp.artifact('member', 10, stage_slug => 'spec', version => 1)->'artifact'
    @> '{"stage":{"slug":"spec","name":"Spec"},"version":1,"body_md":"Before rename"}'::jsonb,
  'a version from before the rename is found under the stage''s current slug');
select ok(pg_temp.artifact('member', 10, stage_slug => 'plan')->'artifact'
    @> '{"stage":{"slug":"spec","name":"Spec"},"version":2,"body_md":"After rename"}'::jsonb,
  'the old slug still finds the renamed stage while no other stage uses it');
select ok(result->'stages' @> '[{"slug":"spec","name":"Spec","versions":2,"latest_version":2}]'::jsonb
    and jsonb_array_length(result->'stages') = 1
    and result->'artifact' @> '{"stage":{"slug":"spec"},"version":1,"body_md":"No stage id"}'::jsonb,
  'an artifact without a stage id belongs to the stage that shares its recorded slug in the session')
from (select pg_temp.artifact('member', 11, stage_slug => 'spec', version => 1) as result) r;
select ok(pg_temp.artifact('member', 12)->'artifact'
    @> '{"stage":{"slug":"build","name":"Build"},"version":1,"body_md":"Old build"}'::jsonb,
  'an artifact without a stage id otherwise belongs to the stage with its slug');
reset role;

-- A new stage takes the free slug: it never shows the renamed stage's work.
select pg_temp.as_service();
insert into public.pipeline_stages(id, workspace_id, pipeline_id, position, slug, name, anyone_can_approve)
values (pg_temp.id(215), pg_temp.id(101), pg_temp.id(201), 3, 'plan', 'New plan', true);
set local role service_role;
select ok(result->'artifact' = 'null'::jsonb and result->'versions' = '[]'::jsonb,
  'a stage without artifacts does not answer with those of the stage that had its slug before')
from (select pg_temp.artifact('member', 10, stage_slug => 'plan') as result) r;
reset role;
select pg_temp.as_service();
insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json, created_at)
values (pg_temp.id(426), pg_temp.id(101), pg_temp.id(320), pg_temp.id(215), 'plan', 2, to_jsonb('New plan work'::text),
  '2026-12-11 03:00Z');
set local role service_role;
select ok(result->'artifact' @> '{"stage":{"slug":"plan","name":"New plan"},"version":2,"body_md":"New plan work"}'::jsonb
    and jsonb_path_query_array(result->'versions', '$[*].version') = '[2]'::jsonb
    and result->'stages' @> '[{"slug":"spec","versions":2},{"slug":"plan","versions":1}]'::jsonb
    and jsonb_array_length(result->'stages') = 2,
  'two stages that used the same slug keep separate artifacts')
from (select pg_temp.artifact('member', 10, stage_slug => 'plan') as result) r;
reset role;
select pg_temp.as_service();
delete from public.sessions where id in (pg_temp.id(320), pg_temp.id(321), pg_temp.id(322));
delete from public.pipeline_stages where id = pg_temp.id(215);
update public.pipeline_stages set slug = 'plan', name = 'Plan' where id = pg_temp.id(211);
reset role;

-- ===========================================================================
-- Runs
-- ===========================================================================
select pg_temp.as_service();
set local role service_role;
create temp table runs_page as select pg_temp.runs('member', 1) as result;
select is((select jsonb_path_query_array(result->'runs', '$[*].path') from runs_page),
  jsonb_build_array('/w/bot-tools-one/runs/' || pg_temp.id(803), '/w/bot-tools-one/runs/' || pg_temp.id(802),
    '/w/bot-tools-one/runs/' || pg_temp.id(801)), 'runs newest first, each with its run page path');
select ok((select run @> jsonb_build_object('status', 'error', 'is_repair', false, 'trigger', 'assignment',
      'stage', jsonb_build_object('slug', 'plan', 'name', 'Plan'), 'duration_seconds', 1800,
      'failure', jsonb_build_object('code', 'timeout', 'category', 'timeout'),
      'usage', jsonb_build_object('input_tokens', null, 'cost_usd', null, 'cost_provenance', 'unavailable'))
    from runs_page, jsonb_array_elements(result->'runs') run where run->>'path' = '/w/bot-tools-one/runs/' || pg_temp.id(802)),
  'a failed run carries its recorded failure classification; unknown usage is null');
select ok((select run @> '{"is_repair":true,"trigger":"manual_retry","failure":null,"finished_at":null}'::jsonb
    from runs_page, jsonb_array_elements(result->'runs') run where run->>'path' = '/w/bot-tools-one/runs/' || pg_temp.id(803)::text),
  'a repair run; a malformed failure record is not returned');
select ok((select run->'usage' @> '{"input_tokens":100,"output_tokens":50,"cost_usd":0.5,"cost_provenance":"measured"}'::jsonb
    and run->'is_repair' = 'null'::jsonb
    from runs_page, jsonb_array_elements(result->'runs') run where run->>'path' = '/w/bot-tools-one/runs/' || pg_temp.id(801)::text),
  'measured usage; a run without a job has no repair flag');
select is((select result->'totals' from runs_page),
  '{"runs":3,"cost_usd":0.5,"runs_without_cost":2,"input_tokens":100,"output_tokens":50,"runs_without_tokens":2}'::jsonb,
  'totals sum known usage and count runs without it');
select ok((select position('leaked-diagnostic' in result::text) = 0 and position('not json' in result::text) = 0
    from runs_page), 'worker diagnostics and raw failure text are never returned');
select ok((select jsonb_array_length(result->'runs') = 2 and (result->>'has_more')::boolean
    from (select pg_temp.runs('member', 1, page_limit => 2) as result) r), 'the limit and has_more');
select is((select jsonb_array_length(result->'runs') from (select pg_temp.runs('member', 1, stage_slug => 'build') as result) r),
  0, 'the stage filter');
select is((select result->'totals'->'cost_usd' from (select pg_temp.runs('member', 1, stage_slug => 'build') as result) r),
  'null'::jsonb, 'no known cost is null, not zero');
select is(pg_temp.runs('member', 2), null, 'runs of an inaccessible session are invisible');
select is(pg_temp.runs('member', 99), null, 'the same as a missing session');
select is(jsonb_array_length(pg_temp.runs('owner', 2)->'runs'), 1, 'the owner reads them');
reset role;

-- ===========================================================================
-- Conversation
-- ===========================================================================
select pg_temp.as_service();
set local role service_role;
create temp table conversation_page as select pg_temp.conversation('member', 1) as result;
select ok((select (result->>'has_more')::boolean and length((result->'messages')::text) <= 6500 + 1300
    and length(result::text) < 12000 from conversation_page),
  'long bodies are cut and the page is held to its character budget');
select ok((select (result->'messages'->-1->>'sequence')::integer = 130
    and (result->'messages'->0->>'sequence')::integer < 130
    and bool_and(length(message->>'body_md') <= 1200 and (message->>'truncated')::boolean)
    from conversation_page, jsonb_array_elements(result->'messages') message group by result),
  'newest last, every body cut to 1,200 characters and flagged');
select ok((select result->'messages'->-1 @> '{"kind":"message","author":"user","author_label":"Owner One"}'::jsonb
    from conversation_page), 'a message carries kind and author');
select ok((select jsonb_array_length(result->'messages') = 2 and (result->>'has_more')::boolean
    and (result->'messages'->0->>'sequence')::integer = 129
    from (select pg_temp.conversation('member', 1, page_limit => 2) as result) r), 'the limit');
select ok((select (result->'messages'->-1->>'sequence')::integer = 109
    from (select pg_temp.conversation('member', 1, before_sequence => 110) as result) r), 'older pages');
select ok((select result->'messages'->0->>'body_md' = 'Fix the alpha login flow' and not (result->>'has_more')::boolean
    from (select pg_temp.conversation('member', 1, before_sequence => 101) as result) r),
  'the first page starts with the initial prompt');
select ok((select result->'clarifications'->0 @> '{"status":"pending","artifact_version":1,"answer":null}'::jsonb
    and length(result->'clarifications'->0->>'question') = 300
    and result->'messages'->-1->>'body_md' = 'Waiting on a clarification'
    from (select pg_temp.conversation('member', 6) as result) r),
  'clarification questions, capped');
select is(pg_temp.conversation('member', 2), null, 'an inaccessible session''s conversation is invisible');
select is(pg_temp.conversation('member', 99), null, 'the same as a missing session');
select is(pg_temp.conversation('foreign', session_id => pg_temp.id(301)), null,
  'another workspace cannot read it by id');
reset role;

-- ===========================================================================
-- Lease fencing (PT409) and revoked authority (42501)
-- ===========================================================================
select pg_temp.as_service();
set local role service_role;
select throws_ok(format($$select public.list_bot_owner_inbox(%L, %L, %L)$$, turn_id, attempt_id, gen_random_uuid()),
  'PT409', 'Bot turn lease is no longer held.', 'a stale lease cannot read the Inbox') from claims where label = 'member';
select throws_ok(format($$select public.get_bot_owner_artifact(%L, %L, %L, 1)$$, turn_id, gen_random_uuid(), lease_id),
  'PT409', 'Bot turn lease is no longer held.', 'another attempt cannot read an artifact')
from claims where label = 'member';
select throws_ok(format($$select public.list_bot_owner_session_runs(%L, %L, %L, 1)$$, gen_random_uuid(), attempt_id, lease_id),
  'PT409', 'Bot turn lease is no longer held.', 'another turn cannot list runs') from claims where label = 'member';
select throws_ok(format($$select public.get_bot_owner_session_conversation(%L, %L, %L, 1)$$, turn_id, attempt_id,
  gen_random_uuid()), 'PT409', 'Bot turn lease is no longer held.', 'a stale lease cannot read a conversation')
from claims where label = 'member';
select throws_ok(format($$select public.get_bot_owner_artifact(%L, %L, %L, 99)$$, turn_id, attempt_id, gen_random_uuid()),
  'PT409', 'Bot turn lease is no longer held.', 'the fence is checked before the session lookup')
from claims where label = 'member';
reset role;
update public.bot_turns set lease_expires_at = clock_timestamp() - interval '1 second',
  deadline_at = clock_timestamp() + interval '1 minute'
where id = (select turn_id from claims where label = 'foreign');
select pg_temp.as_service();
set local role service_role;
select throws_ok(format($$select public.list_bot_owner_session_runs(%L, %L, %L, 1)$$, turn_id, attempt_id, lease_id),
  'PT409', 'Bot turn lease is no longer held.', 'an expired lease cannot read') from claims where label = 'foreign';
reset role;

update public.workspace_members set is_active = false where id = pg_temp.id(5);
select pg_temp.as_service();
set local role service_role;
select throws_ok(format($$select public.list_bot_owner_inbox(%L, %L, %L)$$, turn_id, attempt_id, lease_id),
  '42501', 'The bot''s owner no longer has access.', 'an inactive owner''s bot cannot read the Inbox')
from claims where label = 'revoked';
select throws_ok(format($$select public.get_bot_owner_artifact(%L, %L, %L, 1)$$, turn_id, attempt_id, lease_id),
  '42501', 'The bot''s owner no longer has access.', 'nor artifacts') from claims where label = 'revoked';
select throws_ok(format($$select public.list_bot_owner_session_runs(%L, %L, %L, 1)$$, turn_id, attempt_id, lease_id),
  '42501', 'The bot''s owner no longer has access.', 'nor runs') from claims where label = 'revoked';
select throws_ok(format($$select public.get_bot_owner_session_conversation(%L, %L, %L, 99)$$, turn_id, attempt_id, lease_id),
  '42501', 'The bot''s owner no longer has access.', 'nor conversations, missing or not') from claims where label = 'revoked';
reset role;

-- Revoking the member's factory grant hides the session from every tool.
update public.factory_members set revoked_at = now() where member_id = pg_temp.id(3);
select pg_temp.as_service();
set local role service_role;
select ok(pg_temp.artifact('member', 1) is null and pg_temp.runs('member', 1) is null
    and pg_temp.conversation('member', 1) is null and pg_temp.inbox('member')->'items' = '[]'::jsonb,
  'a member who lost the factory grant sees none of its sessions');
reset role;

select * from finish();
rollback;
