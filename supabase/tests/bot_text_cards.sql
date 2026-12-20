-- Bot cards that carry text the bot drafted (migration
-- 20261220204000_bot_text_cards, docs/architecture/bots.md): request changes,
-- answer a clarification, and start a new session. The worker only stores the
-- card; the member's browser sends the stored text to the member's own route.
-- Covers grants, the input shape, every text bound, each card's state checks
-- and stored identities, visibility, factories for a new session, the caps
-- shared with the other cards, replay byte for byte, the lease fence, revoked
-- owners, event-woken turns, and resolving a new-session card.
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

-- ===========================================================================
-- Fixture
-- ===========================================================================
-- W1 (101): 1 owner, 3 member, 5 member (deactivated later), 6 admin (a turn
-- woken without a member message). W2 (102): 4 owner.
insert into auth.users(id, email)
select pg_temp.id(n), 'bot-text-cards-' || n || '@example.test' from generate_series(1, 6) n;
insert into public.workspaces(id, slug, name) values
  (pg_temp.id(101), 'bot-text-one', 'Bot text one'),
  (pg_temp.id(102), 'bot-text-two', 'Bot text two');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active, full_name) values
  (pg_temp.id(1), pg_temp.id(101), pg_temp.id(1), 'human', 'owner', true, 'Owner One'),
  (pg_temp.id(3), pg_temp.id(101), pg_temp.id(3), 'human', 'member', true, 'Member Three'),
  (pg_temp.id(4), pg_temp.id(102), pg_temp.id(4), 'human', 'owner', true, null),
  (pg_temp.id(5), pg_temp.id(101), pg_temp.id(5), 'human', 'member', true, null),
  (pg_temp.id(6), pg_temp.id(101), pg_temp.id(6), 'human', 'admin', true, null);

-- Factories: default (no definition), payments (no definition, member 3 has no
-- access), platform (a published definition), legacy (archived). W2: default.
set local role service_role;
select lives_ok($$select public.create_factory('b0740000-0000-4000-8000-000000000101',
  'b0740000-0000-4000-8000-000000000001', 'Payments', 'payments')$$, 'fixture: payments');
select lives_ok($$select public.create_factory('b0740000-0000-4000-8000-000000000101',
  'b0740000-0000-4000-8000-000000000001', 'Platform "core"', 'platform')$$, 'fixture: platform');
select lives_ok($$select public.create_factory('b0740000-0000-4000-8000-000000000101',
  'b0740000-0000-4000-8000-000000000001', 'Legacy', 'legacy')$$, 'fixture: legacy');
reset role;
create temp table fixture_factories as
select factory.slug, factory.id, factory.workspace_id from public.factories factory
where factory.workspace_id in (pg_temp.id(101), pg_temp.id(102));
grant select on fixture_factories to authenticated, service_role;
create function pg_temp.factory(ws integer, slug text) returns uuid language sql stable as $$
  select id from fixture_factories where workspace_id = pg_temp.id(ws) and fixture_factories.slug = $2
$$;
-- Rows normally written by RPCs whose preconditions this fixture skips.
set local session_replication_role = replica;
update public.factories set status = 'archived', archived_at = now() where id = pg_temp.factory(101, 'legacy');
insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json,
  canonical_digest, created_by)
values (pg_temp.id(901), pg_temp.id(101), pg_temp.factory(101, 'platform'), 1, '{"v":1}',
    encode(sha256(convert_to('{"v":1}', 'UTF8')), 'hex'), pg_temp.id(1)),
  (pg_temp.id(902), pg_temp.id(101), pg_temp.factory(101, 'platform'), 1, '{"v":2}',
    encode(sha256(convert_to('{"v":2}', 'UTF8')), 'hex'), pg_temp.id(1));
insert into public.factory_definition_activations(workspace_id, factory_id, revision_id, activation_number, created_by)
values (pg_temp.id(101), pg_temp.factory(101, 'platform'), pg_temp.id(901), 1, pg_temp.id(1)),
  (pg_temp.id(101), pg_temp.factory(101, 'platform'), pg_temp.id(902), 2, pg_temp.id(1));
set local session_replication_role = origin;

select pg_temp.as_service();
insert into public.pipelines(id, workspace_id, factory_id, name) values
  (pg_temp.id(201), pg_temp.id(101), pg_temp.factory(101, 'default'), 'Default pipeline'),
  (pg_temp.id(202), pg_temp.id(101), pg_temp.factory(101, 'payments'), 'Payments pipeline'),
  (pg_temp.id(203), pg_temp.id(102), pg_temp.factory(102, 'default'), 'Foreign pipeline');
-- plan: owners and admins review. build and spec: anyone reviews.
insert into public.pipeline_stages(id, workspace_id, pipeline_id, position, slug, name, anyone_can_approve) values
  (pg_temp.id(211), pg_temp.id(101), pg_temp.id(201), 1, 'plan', 'Plan', false),
  (pg_temp.id(214), pg_temp.id(101), pg_temp.id(201), 2, 'build', 'Build', true),
  (pg_temp.id(216), pg_temp.id(101), pg_temp.id(201), 3, 'spec', 'Specification', true),
  (pg_temp.id(212), pg_temp.id(101), pg_temp.id(202), 1, 'plan', 'Plan', true),
  (pg_temp.id(213), pg_temp.id(102), pg_temp.id(203), 1, 'plan', 'Plan', true);

-- W1 default factory, all awaiting review unless noted: #1 plan, #5 build, #7
-- build with an open blocking request, #8 spec with a pending question, #9
-- spec with no question, #10 generating, #13 build with an exhausted budget,
-- #14 build archived. #2 is in payments. W2: #20. -9 is a benchmark.
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id,
  phase_status, archived_at) values
  (pg_temp.id(301), pg_temp.id(101), pg_temp.factory(101, 'default'), 1, 'Alpha login', 'p',
    pg_temp.id(201), pg_temp.id(211), 'in_progress', null),
  (pg_temp.id(302), pg_temp.id(101), pg_temp.factory(101, 'payments'), 2, 'Payments secret', 'p',
    pg_temp.id(202), pg_temp.id(212), 'in_progress', null),
  (pg_temp.id(305), pg_temp.id(101), pg_temp.factory(101, 'default'), 5, 'Build five', 'p',
    pg_temp.id(201), pg_temp.id(214), 'in_progress', null),
  (pg_temp.id(307), pg_temp.id(101), pg_temp.factory(101, 'default'), 7, 'Blocked seven', 'p',
    pg_temp.id(201), pg_temp.id(214), 'in_progress', null),
  (pg_temp.id(308), pg_temp.id(101), pg_temp.factory(101, 'default'), 8, 'Spec eight', 'p',
    pg_temp.id(201), pg_temp.id(216), 'in_progress', null),
  (pg_temp.id(309), pg_temp.id(101), pg_temp.factory(101, 'default'), 9, 'Spec nine', 'p',
    pg_temp.id(201), pg_temp.id(216), 'in_progress', null),
  (pg_temp.id(310), pg_temp.id(101), pg_temp.factory(101, 'default'), 10, 'Running ten', 'p',
    pg_temp.id(201), pg_temp.id(214), 'in_progress', null),
  (pg_temp.id(313), pg_temp.id(101), pg_temp.factory(101, 'default'), 13, 'Exhausted thirteen', 'p',
    pg_temp.id(201), pg_temp.id(214), 'in_progress', null),
  (pg_temp.id(314), pg_temp.id(101), pg_temp.factory(101, 'default'), 14, 'Archived fourteen', 'p',
    pg_temp.id(201), pg_temp.id(214), 'in_progress', null),
  (pg_temp.id(320), pg_temp.id(102), pg_temp.factory(102, 'default'), 20, 'Foreign twenty', 'p',
    pg_temp.id(203), pg_temp.id(213), 'in_progress', null);
reset role;
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id,
  phase_status, execution_purpose)
values (pg_temp.id(399), pg_temp.id(101), pg_temp.factory(101, 'default'), -9, 'Benchmark nine', 'Trial',
  pg_temp.id(201), pg_temp.id(214), 'in_progress', 'benchmark');
select pg_temp.as_service();
insert into public.session_selected_stages(session_id, workspace_id, stage_id)
select s.id, s.workspace_id, s.current_stage_id from public.sessions s
where s.workspace_id in (pg_temp.id(101), pg_temp.id(102))
on conflict do nothing;

insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
values
  (pg_temp.id(401), pg_temp.id(101), pg_temp.id(301), pg_temp.id(211), 'plan', 1, to_jsonb('Plan v1'::text)),
  (pg_temp.id(402), pg_temp.id(101), pg_temp.id(301), pg_temp.id(211), 'plan', 2, to_jsonb('Plan v2'::text)),
  (pg_temp.id(405), pg_temp.id(101), pg_temp.id(305), pg_temp.id(214), 'build', 1, to_jsonb('Build'::text)),
  (pg_temp.id(407), pg_temp.id(101), pg_temp.id(307), pg_temp.id(214), 'build', 1, to_jsonb('Blocked'::text)),
  (pg_temp.id(408), pg_temp.id(101), pg_temp.id(308), pg_temp.id(216), 'spec', 1, to_jsonb('Spec'::text)),
  (pg_temp.id(409), pg_temp.id(101), pg_temp.id(309), pg_temp.id(216), 'spec', 1, to_jsonb('Spec'::text)),
  (pg_temp.id(413), pg_temp.id(101), pg_temp.id(313), pg_temp.id(214), 'build', 1, to_jsonb('Build'::text)),
  (pg_temp.id(414), pg_temp.id(101), pg_temp.id(314), pg_temp.id(214), 'build', 1, to_jsonb('Build'::text)),
  (pg_temp.id(499), pg_temp.id(101), pg_temp.id(399), pg_temp.id(214), 'build', 1, to_jsonb('Benchmark'::text));
update public.sessions s set phase_status = 'awaiting_review', current_artifact_id = a.id,
  current_artifact_version = a.version, artifact_review_revision = 4
from (values (301, 402), (305, 405), (307, 407), (308, 408), (309, 409), (313, 413), (314, 414), (399, 499))
  pair(s_n, a_n)
join public.session_artifacts a on a.id = pg_temp.id(pair.a_n)
where s.id = pg_temp.id(pair.s_n);
reset role;

-- A clarification targets the specification stage, which in production needs a
-- pinned definition; this fixture keeps live stages instead (as
-- bot_read_tools.sql does). Rolled back with the test.
alter table public.sessions drop constraint specification_requires_pinned_definition;
set local session_replication_role = replica;
update public.sessions set specification_stage_id = pg_temp.id(216) where id in (pg_temp.id(308), pg_temp.id(309));
insert into public.session_specification_clarifications(id, workspace_id, factory_id, session_id, stage_id, artifact_id,
  artifact_version, run_id, attempt_count, ordinal, question, status)
values (pg_temp.id(601), pg_temp.id(101), pg_temp.factory(101, 'default'), pg_temp.id(308), pg_temp.id(216),
  pg_temp.id(408), 1, gen_random_uuid(), 1, 1, E'Which database?\nPostgres or "SQLite"? ' || repeat('q', 760), 'pending');
insert into public.artifact_review_threads(workspace_id, session_id, artifact_id, stage_id, stage_slug, artifact_version,
  anchor, kind, status, author_member_id, author_label)
values (pg_temp.id(101), pg_temp.id(307), pg_temp.id(407), pg_temp.id(214), 'build', 1, '{}'::jsonb, 'blocking', 'open',
  pg_temp.id(1), 'Owner One');
update public.sessions set execution_exhaustion_code = 'repair_attempts', execution_exhausted_at = now()
where id = pg_temp.id(313);
update public.sessions set archived_at = '2026-12-18 10:00:00Z' where id = pg_temp.id(314);
set local session_replication_role = origin;

-- Bots and claimed turns.
create temp table claims(label text primary key, turn_id uuid, bot_id uuid, workspace_id uuid, owner_member_id uuid,
  wake_reason public.bot_turn_wake_reason, attempt_count integer, attempt_id uuid, lease_id uuid,
  lease_expires_at timestamptz, deadline_at timestamptz);
grant all on claims to service_role, authenticated;
create function pg_temp.post_and_claim(n integer, ws integer, label text) returns void language plpgsql as $$
begin
  perform pg_temp.login(n);
  set local role authenticated;
  perform public.post_bot_message((public.ensure_my_bot(pg_temp.id(ws))).id, 'Please draft', gen_random_uuid());
  reset role;
  perform pg_temp.as_service();
  set local role service_role;
  insert into claims select label, * from public.claim_bot_turn();
  reset role;
end;
$$;
select pg_temp.post_and_claim(1, 101, 'owner');
select pg_temp.post_and_claim(3, 101, 'member');
select pg_temp.post_and_claim(4, 102, 'foreign');
select pg_temp.post_and_claim(5, 101, 'revoked');
select pg_temp.login(6);
set local role authenticated;
select ok((public.ensure_my_bot(pg_temp.id(101))).id is not null, 'fixture: member 6 has a bot');
reset role;
select ok(internal.enqueue_bot_turn(bot, 'session_event') is not null, 'fixture: an event-woken turn')
from public.bots bot where bot.owner_member_id = pg_temp.id(6);
select pg_temp.as_service();
set local role service_role;
insert into claims select 'event', * from public.claim_bot_turn();
reset role;
select is((select count(*)::integer from claims where turn_id is not null), 5, 'fixture: each bot has a claimed turn');

create temp table step_ids as
select c.label, step, internal.bot_step_uuid('wallie.bot-turn-message.v1', c.turn_id, step) as request_id
from claims c cross join generate_series(0, 9) step;
grant select on step_ids to service_role;
create function pg_temp.propose(label text, step integer, action text, session_number integer, input jsonb)
returns jsonb language sql as $$
  select public.propose_bot_session_action(c.turn_id, c.attempt_id, c.lease_id, $2,
    (select s.request_id from step_ids s where s.label = $1 and s.step = $2), $3, $4, $5)
  from claims c where c.label = $1
$$;
create function pg_temp.feedback(text text) returns jsonb language sql immutable as $$
  select jsonb_build_object('feedback', text)
$$;
create function pg_temp.card(message_id text) returns public.bot_messages language sql as $$
  select m.* from public.bot_messages m where m.id = message_id::uuid
$$;
create function pg_temp.cards(label text) returns integer language sql as $$
  select count(*)::integer from public.bot_messages m join claims c on c.bot_id = m.bot_id
  where c.label = $1 and m.kind = 'card'
$$;

-- ===========================================================================
-- Grants, limits and the old signature
-- ===========================================================================
select ok(has_function_privilege('service_role', 'public.propose_bot_session_action(uuid,uuid,uuid,integer,uuid,text,integer,jsonb)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.propose_bot_session_action(uuid,uuid,uuid,integer,uuid,text,integer,jsonb)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.propose_bot_session_action(uuid,uuid,uuid,integer,uuid,text,integer,jsonb)', 'EXECUTE'),
  'only the service role proposes cards');
select ok(not exists (select 1 from pg_proc proc join pg_namespace ns on ns.oid = proc.pronamespace
    where ns.nspname = 'public' and proc.proname = 'propose_bot_session_action' and proc.pronargs <> 8),
  'the 7-argument signature is gone, so named calls are never ambiguous');
select ok((select proc.prosecdef and proc.proconfig @> array['search_path=""'] from pg_proc proc
    where proc.oid = 'public.propose_bot_session_action(uuid,uuid,uuid,integer,uuid,text,integer,jsonb)'::regprocedure),
  'the propose RPC is security definer with an empty search_path');
select ok(bool_and(not has_function_privilege(role, signature, 'EXECUTE')),
  'the input helpers are not callable by API roles')
from unnest(array['authenticated', 'anon', 'service_role']) role
cross join unnest(array[
  'internal.bot_card_input_limits()',
  'internal.bot_card_input_problem(text,integer,boolean)'
]::regprocedure[]) signature;
select is((select row(l.*)::text from internal.bot_card_input_limits() l), '(4000,2000,6000,200)',
  'limits: feedback 4000, answer 2000, prompt 6000, title 200');

-- ===========================================================================
-- Input shape (22023) and the fence
-- ===========================================================================
select pg_temp.as_service();
set local role service_role;
select throws_ok(format($$select public.propose_bot_session_action(%L, %L, %L, 0, %L, 'request_changes', 5)$$,
    c.turn_id, c.attempt_id, c.lease_id, s.request_id),
  '22023', 'request_changes takes {feedback}.', 'request_changes needs feedback')
from claims c join step_ids s on s.label = c.label and s.step = 0 where c.label = 'owner';
select throws_ok(format($$select public.propose_bot_session_action(%L, %L, %L, 0, %L, 'request_changes', 5,
      '{"feedback":"x","extra":1}')$$, c.turn_id, c.attempt_id, c.lease_id, s.request_id),
  '22023', 'request_changes takes {feedback}.', 'and nothing else')
from claims c join step_ids s on s.label = c.label and s.step = 0 where c.label = 'owner';
select throws_ok(format($$select public.propose_bot_session_action(%L, %L, %L, 0, %L, 'answer_clarification', 8,
      '{"answer":7}')$$, c.turn_id, c.attempt_id, c.lease_id, s.request_id),
  '22023', 'answer_clarification takes {answer}.', 'an answer is a string')
from claims c join step_ids s on s.label = c.label and s.step = 0 where c.label = 'owner';
select throws_ok(format($$select public.propose_bot_session_action(%L, %L, %L, 0, %L, 'approve', 1,
      '{"feedback":"x"}')$$, c.turn_id, c.attempt_id, c.lease_id, s.request_id),
  '22023', 'This action takes no input.', 'the older actions take no text')
from claims c join step_ids s on s.label = c.label and s.step = 0 where c.label = 'owner';
select throws_ok(format($$select public.propose_bot_session_action(%L, %L, %L, 0, %L, 'create_session', 5,
      '{"factory":"default","prompt":"x"}')$$, c.turn_id, c.attempt_id, c.lease_id, s.request_id),
  '22023', null, 'a new session takes no session number')
from claims c join step_ids s on s.label = c.label and s.step = 0 where c.label = 'owner';
select throws_ok(format($$select public.propose_bot_session_action(%L, %L, %L, 0, %L, 'request_changes', null,
      '{"feedback":"x"}')$$, c.turn_id, c.attempt_id, c.lease_id, s.request_id),
  '22023', null, 'every other action needs one')
from claims c join step_ids s on s.label = c.label and s.step = 0 where c.label = 'owner';
select throws_ok(format($$select public.propose_bot_session_action(%L, %L, %L, 0, %L, 'create_session', null,
      '{"factory":"default"}')$$, c.turn_id, c.attempt_id, c.lease_id, s.request_id),
  '22023', 'create_session takes {factory, title?, prompt}.', 'a new session needs a prompt')
from claims c join step_ids s on s.label = c.label and s.step = 0 where c.label = 'owner';
select throws_ok(format($$select public.propose_bot_session_action(%L, %L, %L, 0, %L, 'create_session', null,
      '{"factory":"default","prompt":"x","repository":"r"}')$$, c.turn_id, c.attempt_id, c.lease_id, s.request_id),
  '22023', 'create_session takes {factory, title?, prompt}.', 'and takes no other option')
from claims c join step_ids s on s.label = c.label and s.step = 0 where c.label = 'owner';
select throws_ok(format($$select public.propose_bot_session_action(%L, %L, %L, 0, %L, 'request_changes', 5,
      '{"feedback":"x"}')$$, c.turn_id, c.attempt_id, gen_random_uuid(), s.request_id),
  'PT409', 'Bot turn lease is no longer held.', 'a stale lease cannot propose text cards')
from claims c join step_ids s on s.label = c.label and s.step = 0 where c.label = 'owner';
select throws_ok(format($$select public.propose_bot_session_action(%L, %L, %L, 0, %L, 'create_session', null,
      '{"factory":"default","prompt":"x"}')$$, c.turn_id, gen_random_uuid(), c.lease_id, s.request_id),
  'PT409', 'Bot turn lease is no longer held.', 'nor new-session cards')
from claims c join step_ids s on s.label = c.label and s.step = 0 where c.label = 'owner';
select is(pg_temp.propose('event', 0, 'request_changes', 5, pg_temp.feedback('Shorter')),
  '{"status":"refused","code":"not_allowed_on_this_turn"}'::jsonb, 'an event-woken turn cannot request changes');
select is(pg_temp.propose('event', 0, 'create_session', null, '{"factory":"default","prompt":"Do it"}'),
  '{"status":"refused","code":"not_allowed_on_this_turn"}'::jsonb, 'nor start a session');
select is(pg_temp.cards('event'), 0, 'and stores nothing');

-- ===========================================================================
-- Text bounds: refused with invalid_arguments, never cut
-- ===========================================================================
create temp table text_cases(label text, action text, session_number integer, input jsonb, expected jsonb, why text);
insert into text_cases values
  ('member', 'request_changes', 5, pg_temp.feedback(repeat('é', 4001)),
    '{"status":"refused","code":"invalid_arguments","reason":"feedback_too_long","limit":4000}', 'feedback over 4000'),
  ('member', 'request_changes', 5, pg_temp.feedback('   '),
    '{"status":"refused","code":"invalid_arguments","reason":"feedback_empty"}', 'blank feedback'),
  ('member', 'request_changes', 5, pg_temp.feedback(E'Shorter\n'),
    '{"status":"refused","code":"invalid_arguments","reason":"feedback_untrimmed"}', 'untrimmed feedback'),
  ('member', 'request_changes', 5, pg_temp.feedback(E'\u00a0Shorter'),
    '{"status":"refused","code":"invalid_arguments","reason":"feedback_untrimmed"}', 'a leading no-break space'),
  ('member', 'request_changes', 5, pg_temp.feedback(E'Bell\u0007here'),
    '{"status":"refused","code":"invalid_arguments","reason":"feedback_control_characters"}', 'a control character'),
  ('member', 'request_changes', 5, pg_temp.feedback(E'Carriage\rreturn'),
    '{"status":"refused","code":"invalid_arguments","reason":"feedback_control_characters"}', 'a carriage return'),
  ('member', 'request_changes', 5, pg_temp.feedback(E'Hidden\u200btext'),
    '{"status":"refused","code":"invalid_arguments","reason":"feedback_invisible_characters"}', 'a zero-width space'),
  ('member', 'request_changes', 5, pg_temp.feedback(E'Bidi \u202Eoverride'),
    '{"status":"refused","code":"invalid_arguments","reason":"feedback_invisible_characters"}', 'a bidi override'),
  ('member', 'answer_clarification', 8, jsonb_build_object('answer', repeat('a', 2001)),
    '{"status":"refused","code":"invalid_arguments","reason":"answer_too_long","limit":2000}', 'an answer over 2000'),
  ('member', 'create_session', null, jsonb_build_object('factory', 'default', 'prompt', repeat('p', 6001)),
    '{"status":"refused","code":"invalid_arguments","reason":"prompt_too_long","limit":6000}', 'a prompt over 6000'),
  ('member', 'create_session', null, jsonb_build_object('factory', 'default', 'prompt', 'Go', 'title', repeat('t', 201)),
    '{"status":"refused","code":"invalid_arguments","reason":"title_too_long","limit":200}', 'a title over 200'),
  ('member', 'create_session', null, jsonb_build_object('factory', 'default', 'prompt', 'Go', 'title', E'Two\nlines'),
    '{"status":"refused","code":"invalid_arguments","reason":"title_control_characters"}', 'a title on two lines'),
  ('member', 'create_session', null, jsonb_build_object('factory', 'default', 'prompt', 'Go', 'title', ''),
    '{"status":"refused","code":"invalid_arguments","reason":"title_empty"}', 'an empty title (omit it instead)');
grant select on text_cases to service_role;
select is(pg_temp.propose(t.label, 0, t.action, t.session_number, t.input), t.expected, 'refused: ' || t.why)
from text_cases t;
select is(pg_temp.cards('member'), 0, 'text refusals store nothing');

-- ===========================================================================
-- Visibility and state checks
-- ===========================================================================
create temp table refusals(label text, action text, session_number integer, input jsonb, expected jsonb);
insert into refusals values
  ('member', 'request_changes', 2, pg_temp.feedback('x'), '{"status":"refused","code":"not_found"}'),
  ('member', 'request_changes', 99, pg_temp.feedback('x'), '{"status":"refused","code":"not_found"}'),
  ('member', 'request_changes', 20, pg_temp.feedback('x'), '{"status":"refused","code":"not_found"}'),
  ('member', 'request_changes', -9, pg_temp.feedback('x'), '{"status":"refused","code":"not_found"}'),
  ('foreign', 'request_changes', 5, pg_temp.feedback('x'), '{"status":"refused","code":"not_found"}'),
  ('member', 'answer_clarification', 2, '{"answer":"x"}', '{"status":"refused","code":"not_found"}'),
  ('member', 'answer_clarification', -9, '{"answer":"x"}', '{"status":"refused","code":"not_found"}'),
  ('member', 'request_changes', 1, pg_temp.feedback('x'),
    '{"status":"refused","code":"not_allowed","reason":"not_an_approver"}'),
  ('member', 'request_changes', 10, pg_temp.feedback('x'),
    '{"status":"refused","code":"invalid_state","reason":"not_awaiting_review"}'),
  ('member', 'request_changes', 14, pg_temp.feedback('x'),
    '{"status":"refused","code":"invalid_state","reason":"archived"}'),
  ('member', 'request_changes', 8, pg_temp.feedback('x'),
    '{"status":"refused","code":"invalid_state","reason":"clarification_pending"}'),
  ('member', 'request_changes', 13, pg_temp.feedback('x'),
    '{"status":"refused","code":"budget_exhausted","reason":"repair_attempts"}'),
  ('member', 'answer_clarification', 9, '{"answer":"x"}',
    '{"status":"refused","code":"invalid_state","reason":"no_pending_clarification"}'),
  ('member', 'answer_clarification', 5, '{"answer":"x"}',
    '{"status":"refused","code":"invalid_state","reason":"no_pending_clarification"}'),
  ('member', 'answer_clarification', 10, '{"answer":"x"}',
    '{"status":"refused","code":"invalid_state","reason":"no_pending_clarification"}'),
  ('member', 'answer_clarification', 14, '{"answer":"x"}',
    '{"status":"refused","code":"invalid_state","reason":"archived"}'),
  ('member', 'approve', 8, null, '{"status":"refused","code":"invalid_state","reason":"clarification_pending"}'),
  ('member', 'create_session', null, '{"factory":"payments","prompt":"x"}',
    '{"status":"refused","code":"not_found","reason":"factory_not_found"}'),
  ('member', 'create_session', null, '{"factory":"platform","prompt":"x"}',
    '{"status":"refused","code":"not_found","reason":"factory_not_found"}'),
  ('member', 'create_session', null, '{"factory":"missing","prompt":"x"}',
    '{"status":"refused","code":"not_found","reason":"factory_not_found"}'),
  ('foreign', 'create_session', null, '{"factory":"platform","prompt":"x"}',
    '{"status":"refused","code":"not_found","reason":"factory_not_found"}'),
  ('owner', 'create_session', null, '{"factory":"legacy","prompt":"x"}',
    '{"status":"refused","code":"invalid_state","reason":"factory_archived"}'),
  ('owner', 'create_session', null, '{"factory":"payments","prompt":"x"}',
    '{"status":"refused","code":"invalid_state","reason":"factory_definition_required"}');
grant select on refusals to service_role;
select is(pg_temp.propose(r.label, 0, r.action, r.session_number, r.input), r.expected,
  format('%s by %s of %s is refused: %s', r.action, r.label, coalesce('#' || r.session_number, r.input->>'factory'),
    coalesce(r.expected->>'reason', r.expected->>'code')))
from refusals r;
select is(pg_temp.cards('member') + pg_temp.cards('owner') + pg_temp.cards('foreign'), 0, 'refusals store nothing');

-- ===========================================================================
-- Accepted cards and what they store
-- ===========================================================================
create temp table proposed(label text, step integer, result jsonb);
grant all on proposed to service_role;
create temp table texts(name text primary key, value text);
insert into texts values
  ('feedback', E'Split the migration into two steps:\n\t1. add the column\n\t2. backfill it.\nKeep "quotes" & <tags> as typed. ' || repeat('é', 3895)),
  ('answer', E'Postgres.\nWe already run it.'),
  ('prompt', E'# Add CSV export\n\nExport the report as CSV.\n- keep the column order\n- *no* HTML'),
  ('title', 'CSV export for reports');
grant select on texts to service_role;
select is(char_length(value), 4000, 'fixture: the feedback is exactly at the limit') from texts where name = 'feedback';

-- The member requests changes on #7 (an open blocking request does not refuse it).
insert into proposed select 'member', 0, pg_temp.propose('member', 0, 'request_changes', 7,
  pg_temp.feedback((select value from texts where name = 'feedback')));
reset role;
select ok((select m.author = 'bot' and m.kind = 'card' and m.turn_id = c.turn_id
    and m.body_md = 'Request changes to the Build stage (version 1) of #7 "Blocked seven".'
    and m.payload @> jsonb_build_object('card', 'session_action', 'version', 1, 'action', 'request_changes',
      'step', 0, 'request_id', internal.bot_step_uuid('wallie.bot-card-command.v1', c.turn_id, 0),
      'resolution_request_id', internal.bot_step_uuid('wallie.bot-card-resolution.v1', c.turn_id, 0),
      'session', jsonb_build_object('id', pg_temp.id(307), 'number', 7, 'title', 'Blocked seven',
        'path', '/w/bot-text-one/sessions/7', 'workspace_id', pg_temp.id(101),
        'factory_id', pg_temp.factory(101, 'default')))
    and m.payload->'expected' = jsonb_build_object('stage_id', pg_temp.id(214), 'stage_slug', 'build',
      'stage_name', 'Build', 'artifact_id', pg_temp.id(407), 'artifact_version', 1, 'review_revision', 4)
    and m.payload->'input'->>'feedback' = (select value from texts where name = 'feedback')
    and convert_to(m.payload->'input'->>'feedback', 'UTF8')
      = convert_to((select value from texts where name = 'feedback'), 'UTF8')
    and position('Split the migration' in m.body_md) = 0
    from public.bot_messages m join claims c on c.label = 'member'
    where m.id = (select (result->'card'->>'message_id')::uuid from proposed where label = 'member' and step = 0)),
  'request changes stores the exact feedback byte for byte, the review identities, and a sentence without the text');
set local role service_role;

insert into proposed select 'member', 1, pg_temp.propose('member', 1, 'answer_clarification', 8,
  jsonb_build_object('answer', (select value from texts where name = 'answer')));
select ok((select payload->'expected' = jsonb_build_object('stage_id', pg_temp.id(216), 'stage_slug', 'spec',
      'stage_name', 'Specification', 'clarification_id', pg_temp.id(601),
      'question', E'Which database?\nPostgres or "SQLite"? ' || repeat('q', 760),
      'artifact_id', pg_temp.id(408), 'artifact_version', 1, 'review_revision', 4)
    and payload->'input' = jsonb_build_object('answer', E'Postgres.\nWe already run it.')
    and body_md = 'Answer the question on the Specification stage (version 1) of #8 "Spec eight".'
    from pg_temp.card((select result->'card'->>'message_id' from proposed where label = 'member' and step = 1))),
  'answer stores the clarification, its whole question, the review identities and the exact answer');

-- The owner starts sessions: platform (published definition) and default (none).
insert into proposed select 'owner', 0, pg_temp.propose('owner', 0, 'create_session', null,
  jsonb_build_object('factory', 'platform', 'title', (select value from texts where name = 'title'),
    'prompt', (select value from texts where name = 'prompt')));
select is((select result - 'card' from proposed where label = 'owner' and step = 0),
  '{"status":"confirmation_requested","factory":{"slug":"platform","name":"Platform \"core\""}}'::jsonb,
  'a new-session proposal names the factory');
reset role;
select ok((select m.body_md = 'Start a new session in Platform "core": "CSV export for reports".'
    and m.payload - 'expires_at' = jsonb_build_object('card', 'new_session', 'version', 1,
      'action', 'create_session', 'step', 0,
      'request_id', internal.bot_step_uuid('wallie.bot-card-command.v1', c.turn_id, 0),
      'resolution_request_id', internal.bot_step_uuid('wallie.bot-card-resolution.v1', c.turn_id, 0),
      'workspace', jsonb_build_object('id', pg_temp.id(101), 'slug', 'bot-text-one'),
      'factory', jsonb_build_object('id', pg_temp.factory(101, 'platform'), 'slug', 'platform',
        'name', 'Platform "core"', 'is_default', false),
      'expected', jsonb_build_object('scope', 'factory',
        'definition_digest', encode(sha256(convert_to('{"v":2}', 'UTF8')), 'hex')),
      'input', jsonb_build_object('title', 'CSV export for reports', 'prompt', (select value from texts where name = 'prompt')))
    and (m.payload->>'expires_at')::timestamptz between now() + interval '23 hours 59 minutes'
      and clock_timestamp() + interval '24 hours'
    from public.bot_messages m join claims c on c.label = 'owner'
    where m.id = (select (result->'card'->>'message_id')::uuid from proposed where label = 'owner' and step = 0)),
  'the new-session card stores the newest activation''s digest, the factory, and the exact title and prompt');
set local role service_role;
insert into proposed select 'owner', 1, pg_temp.propose('owner', 1, 'create_session', null,
  jsonb_build_object('factory', 'default', 'prompt', 'Fix the flaky checkout test.'));
select ok((select payload->'expected' = '{"scope":"workspace_default","definition_digest":null}'::jsonb
    and payload->'input' = '{"title":null,"prompt":"Fix the flaky checkout test."}'::jsonb
    and payload->'factory'->>'is_default' = 'true'
    and body_md = 'Start a new session in Default factory.'
    from pg_temp.card((select result->'card'->>'message_id' from proposed where label = 'owner' and step = 1))),
  'the default factory without a definition starts like the dialog''s workspace default, with no title');

-- The caps cover every card kind: an approve card is the third, a fourth is refused.
insert into proposed select 'owner', 2, pg_temp.propose('owner', 2, 'approve', 1, null);
select is((select result->>'status' from proposed where label = 'owner' and step = 2), 'confirmation_requested',
  'an approve card counts with the text cards');
select is(pg_temp.propose('owner', 3, 'request_changes', 5, pg_temp.feedback('More tests')),
  '{"status":"refused","code":"limit_reached","reason":"per_turn","limit":3}'::jsonb,
  'the fourth card of a turn is refused, whatever its kind');

-- ===========================================================================
-- Replay: the same step and the same bytes return the stored card
-- ===========================================================================
reset role;
update public.sessions set artifact_review_revision = 5 where id = pg_temp.id(307);
create temp table counts as select count(*) as n from public.bot_messages m join claims c on c.bot_id = m.bot_id
  where c.label = 'member';
grant select on counts to service_role;
set local role service_role;
select is(pg_temp.propose('member', 0, 'request_changes', 7,
    pg_temp.feedback((select value from texts where name = 'feedback'))) - 'session',
  jsonb_build_object('status', 'confirmation_requested', 'replayed', true,
    'card', (select result->'card' from proposed where label = 'member' and step = 0)),
  'replaying a step returns the stored card, even after the review moved on');
select is((select count(*) from public.bot_messages m join claims c on c.bot_id = m.bot_id where c.label = 'member'),
  (select n from counts), 'and appends nothing');
select throws_ok(format($$select public.propose_bot_session_action(%L, %L, %L, 0, %L, 'request_changes', 7, %L)$$,
    c.turn_id, c.attempt_id, c.lease_id, s.request_id,
    pg_temp.feedback((select value from texts where name = 'feedback') || '!')),
  'P0005', null, 'the same step with one more character is a conflict')
from claims c join step_ids s on s.label = c.label and s.step = 0 where c.label = 'member';
select throws_ok(format($$select public.propose_bot_session_action(%L, %L, %L, 0, %L, 'create_session', null, %L)$$,
    c.turn_id, c.attempt_id, c.lease_id, s.request_id,
    jsonb_build_object('factory', 'default', 'title', 'CSV export for reports',
      'prompt', (select value from texts where name = 'prompt'))),
  'P0005', null, 'a new session replayed in another factory is a conflict')
from claims c join step_ids s on s.label = c.label and s.step = 0 where c.label = 'owner';
select ok((pg_temp.propose('owner', 0, 'create_session', null,
    jsonb_build_object('factory', 'platform', 'title', 'CSV export for reports',
      'prompt', (select value from texts where name = 'prompt')))->>'replayed')::boolean,
  'a new-session card replays with the same bytes');

-- ===========================================================================
-- Per day: one budget of 30 for every card kind
-- ===========================================================================
reset role;
create temp table old_turn(id uuid, bot_id uuid);
with inserted as (
  insert into public.bot_turns(bot_id, workspace_id, wake_reason, status, attempt_count, finished_at)
  select bot_id, workspace_id, 'user_message', 'succeeded', 1, now() - interval '2 days' from claims where label = 'owner'
  returning id, bot_id
) insert into old_turn select * from inserted;
select ok(count(*) = 26, 'fixture: earlier cards')
from old_turn t cross join generate_series(1, 26) n
cross join lateral internal.append_bot_message((select b from public.bots b where b.id = t.bot_id), t.id,
  ('b0740000-0000-4000-9000-' || lpad(n::text, 12, '0'))::uuid, 'bot', 'card', 'Earlier card', '{}'::jsonb) appended;
select is((select count(*)::integer from public.bot_messages m join claims c on c.bot_id = m.bot_id
  where c.label = 'owner' and m.kind = 'card' and m.created_at > clock_timestamp() - interval '24 hours'), 29,
  'fixture: 29 cards in the last 24 hours');
update public.bot_turns set status = 'succeeded', finished_at = now()
where id = (select turn_id from claims where label = 'owner');
select pg_temp.login(1);
set local role authenticated;
select ok((public.post_bot_message((select bot_id from claims where label = 'owner'), 'And this', gen_random_uuid())).id
  is not null, 'fixture: the owner asks again');
reset role;
select pg_temp.as_service();
set local role service_role;
insert into claims select 'owner2', * from public.claim_bot_turn();
reset role;
insert into step_ids select 'owner2', step, internal.bot_step_uuid('wallie.bot-turn-message.v1', c.turn_id, step)
from claims c cross join generate_series(0, 9) step where c.label = 'owner2';
set local role service_role;
select is(pg_temp.propose('owner2', 0, 'create_session', null, '{"factory":"default","prompt":"Thirty"}')->>'status',
  'confirmation_requested', 'the 30th card in 24 hours is allowed');
select is(pg_temp.propose('owner2', 1, 'request_changes', 5, pg_temp.feedback('Thirty-one')),
  '{"status":"refused","code":"limit_reached","reason":"per_day","limit":30}'::jsonb,
  'the 31st is refused, whatever its kind');
reset role;

-- ===========================================================================
-- Revoked owner
-- ===========================================================================
update public.workspace_members set is_active = false where id = pg_temp.id(5);
select pg_temp.as_service();
set local role service_role;
select throws_ok(format($$select public.propose_bot_session_action(%L, %L, %L, 0, %L, 'create_session', null,
      '{"factory":"default","prompt":"x"}')$$, c.turn_id, c.attempt_id, c.lease_id, s.request_id),
  '42501', 'The bot''s owner no longer has access.', 'an inactive owner''s bot cannot propose a new session')
from claims c join step_ids s on s.label = c.label and s.step = 0 where c.label = 'revoked';
reset role;

-- ===========================================================================
-- resolve_bot_card resolves new-session cards
-- ===========================================================================
create temp table card_ids as select label, step, (result->'card'->>'message_id')::uuid as id from proposed;
grant select on card_ids to authenticated;
create temp table bot_ids as select label, bot_id from claims;
grant select on bot_ids to authenticated;
select pg_temp.login(1);
set local role authenticated;
select ok((public.resolve_bot_card((select bot_id from bot_ids where label = 'owner'),
    (select id from card_ids where label = 'owner' and step = 0), 'confirmed')).payload
    = jsonb_build_object('code', 'card_resolved', 'card_message_id', (select id from card_ids where label = 'owner' and step = 0),
      'outcome', 'confirmed', 'result_code', null),
  'a new-session card is resolved like any card');
select is((public.resolve_bot_card((select bot_id from bot_ids where label = 'owner'),
    (select id from card_ids where label = 'owner' and step = 1), 'failed', 'stale')).payload->>'result_code', 'stale',
  'with a failure code');
reset role;
select pg_temp.login(3);
set local role authenticated;
select is((public.resolve_bot_card((select bot_id from bot_ids where label = 'member'),
    (select id from card_ids where label = 'member' and step = 0), 'dismissed')).payload->>'outcome', 'dismissed',
  'a request-changes card is dismissed');
reset role;

-- ===========================================================================
-- resolve_bot_card records the text the member sent (migration
-- 20261220214400_bot_card_sent_text)
-- ===========================================================================
select ok(has_function_privilege('authenticated', 'public.resolve_bot_card(uuid,uuid,text,text,text)', 'EXECUTE')
    and not has_function_privilege('service_role', 'public.resolve_bot_card(uuid,uuid,text,text,text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.resolve_bot_card(uuid,uuid,text,text,text)', 'EXECUTE')
    and not exists (select 1 from pg_proc proc join pg_namespace ns on ns.oid = proc.pronamespace
      where ns.nspname = 'public' and proc.proname = 'resolve_bot_card' and proc.pronargs <> 5)
    and (select proc.prosecdef and proc.proconfig @> array['search_path=""'] from pg_proc proc
      where proc.oid = 'public.resolve_bot_card(uuid,uuid,text,text,text)'::regprocedure),
  'resolve_bot_card has one 5-argument signature, members only, security definer with an empty search_path');

-- Fresh copies of stored cards, each with its own resolution request id.
create function pg_temp.copy_card(source uuid, n integer) returns uuid language sql as $$
  select (internal.append_bot_message(b, m.turn_id, pg_temp.id(9000 + n), 'bot', 'card', m.body_md,
    m.payload || jsonb_build_object('resolution_request_id', pg_temp.id(9500 + n)))).id
  from public.bot_messages m join public.bots b on b.id = m.bot_id where m.id = source
$$;
create temp table sent_cards as select * from (values
  ('feedback_edited', pg_temp.copy_card((select id from card_ids where label = 'member' and step = 0), 1)),
  ('feedback_unedited', pg_temp.copy_card((select id from card_ids where label = 'member' and step = 0), 2)),
  ('answer', pg_temp.copy_card((select id from card_ids where label = 'member' and step = 1), 3)),
  ('approve', pg_temp.copy_card((select id from card_ids where label = 'owner' and step = 2), 4)),
  ('prompt', pg_temp.copy_card((select id from card_ids where label = 'owner' and step = 1), 5))
) card(name, id);
grant select on sent_cards to authenticated;
create function pg_temp.resolve(bot text, card text, outcome text, code text, sent text)
returns public.bot_messages language sql as $$
  select public.resolve_bot_card((select bot_id from bot_ids where label = bot),
    (select id from sent_cards where name = card), outcome, code, sent)
$$;
create function pg_temp.resolve_sql(bot text, card text, outcome text, code text, sent text) returns text
language sql as $$ select format('select pg_temp.resolve(%L, %L, %L, %L, %L)', bot, card, outcome, code, sent) $$;
create function pg_temp.notices() returns integer language sql as $$
  select count(*)::integer from public.bot_messages m where m.kind = 'notice'
    and m.payload->>'code' = 'card_resolved'
$$;

select pg_temp.login(3);
set local role authenticated;
select throws_ok(pg_temp.resolve_sql('member', 'feedback_edited', 'dismissed', null, 'Edited.'),
  '22023', 'A dismissed card sent no text.', 'a dismissal carries no sent text');
select throws_ok(pg_temp.resolve_sql('member', 'feedback_edited', 'confirmed', null, ''),
  '22023', 'The sent text is not text a card may send.', 'an empty sent text is refused');
select throws_ok(pg_temp.resolve_sql('member', 'feedback_edited', 'confirmed', null, E' \n\t '),
  '22023', 'The sent text is not text a card may send.', 'a blank sent text is refused');
select throws_ok(pg_temp.resolve_sql('member', 'feedback_edited', 'confirmed', null, ' Edited.'),
  '22023', 'The sent text is not text a card may send.', 'an untrimmed sent text is refused, never repaired');
select throws_ok(pg_temp.resolve_sql('member', 'feedback_edited', 'confirmed', null, E'Edi\u200bted.'),
  '22023', 'The sent text is not text a card may send.', 'a sent text with invisible characters is refused');
select throws_ok(pg_temp.resolve_sql('member', 'feedback_edited', 'confirmed', null, repeat('é', 4001)),
  '22023', 'The sent text is not text a card may send.', 'feedback over 4,000 code points is refused');
select is(pg_temp.notices(), 1, 'a refused sent text writes nothing (the member sees one resolution so far)');

select ok((select r.payload = jsonb_build_object('code', 'card_resolved',
      'card_message_id', (select id from sent_cards where name = 'feedback_edited'),
      'outcome', 'confirmed', 'result_code', null, 'sent_text', E'Edited:\n\tkeep "both" steps.')
    and r.body_md = 'Confirmed.' and r.author = 'system' and r.turn_id is null
    from pg_temp.resolve('member', 'feedback_edited', 'confirmed', null, E'Edited:\n\tkeep "both" steps.') r),
  'an edited text is stored with the confirmation, exactly as sent');
select is((pg_temp.resolve('member', 'feedback_edited', 'confirmed', null, E'Edited:\n\tkeep "both" steps.')).payload->>'sent_text',
  E'Edited:\n\tkeep "both" steps.', 'repeating the same edited text returns the stored notice');
select is(pg_temp.notices(), 2, 'a repeat writes nothing');
select throws_ok(pg_temp.resolve_sql('member', 'feedback_edited', 'confirmed', null, 'Another edit.'),
  'P0005', 'This card was already resolved differently.', 'a different sent text never overwrites the stored one');
select throws_ok(pg_temp.resolve_sql('member', 'feedback_edited', 'confirmed', null, null),
  'P0005', 'This card was already resolved differently.', 'nor does a repeat that claims the draft was sent');
select throws_ok(pg_temp.resolve_sql('member', 'feedback_edited', 'confirmed', null,
    (select payload->'input'->>'feedback' from public.bot_messages where id = (select id from sent_cards where name = 'feedback_edited'))),
  'P0005', 'This card was already resolved differently.', 'nor does a repeat with the drafted text');

select ok((select r.payload = jsonb_build_object('code', 'card_resolved',
      'card_message_id', (select id from sent_cards where name = 'feedback_unedited'),
      'outcome', 'confirmed', 'result_code', null)
    from pg_temp.resolve('member', 'feedback_unedited', 'confirmed', null,
      (select payload->'input'->>'feedback' from public.bot_messages where id = (select id from sent_cards where name = 'feedback_unedited'))) r),
  'a sent text equal to the draft (4,000 code points) is not an edit and stores nothing');
select is((pg_temp.resolve('member', 'feedback_unedited', 'confirmed', null, null)).payload ? 'sent_text', false,
  'so a repeat without a sent text returns the same notice');
select throws_ok(pg_temp.resolve_sql('member', 'feedback_unedited', 'confirmed', null, 'Edited later.'),
  'P0005', 'This card was already resolved differently.', 'and an edit after the fact is refused');

select throws_ok(pg_temp.resolve_sql('member', 'answer', 'failed', 'unconfirmed', repeat('b', 2001)),
  '22023', 'The sent text is not text a card may send.', 'an answer is held to its own limit of 2,000');
select is((select row(r.payload->>'outcome', r.payload->>'result_code', char_length(r.payload->>'sent_text'))::text
    from pg_temp.resolve('member', 'answer', 'failed', 'unconfirmed', repeat('b', 2000)) r),
  '(failed,unconfirmed,2000)', 'a failed send records the text that may have gone out');
reset role;

select pg_temp.login(1);
set local role authenticated;
select throws_ok(pg_temp.resolve_sql('owner', 'approve', 'confirmed', null, 'Approve it.'),
  '22023', 'This card has no text to send.', 'a card without drafted text refuses a sent text');
select ok((pg_temp.resolve('owner', 'approve', 'confirmed', null, null)).payload->>'outcome' = 'confirmed',
  'and resolves without one');
select throws_ok(pg_temp.resolve_sql('owner', 'prompt', 'confirmed', null, repeat('p', 6001)),
  '22023', 'The sent text is not text a card may send.', 'a prompt over 6,000 code points is refused');
reset role;
select pg_temp.login(3);
set local role authenticated;
select throws_ok(pg_temp.resolve_sql('owner', 'prompt', 'confirmed', null, 'Mine now.'),
  '42501', 'Bot is unavailable.', 'another member cannot resolve the owner''s card, with or without text');
reset role;
select pg_temp.login(1);
set local role authenticated;
select is(char_length((pg_temp.resolve('owner', 'prompt', 'confirmed', null, repeat('p', 6000))).payload->>'sent_text'),
  6000, 'an edited prompt at the limit is stored');
reset role;

select * from finish();
rollback;
