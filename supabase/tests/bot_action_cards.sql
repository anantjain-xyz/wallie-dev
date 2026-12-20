-- Bot action cards (migration 20261220203800_bot_action_cards,
-- docs/architecture/bots.md): the bot proposes a session action as a card the
-- member confirms; the worker never changes a session. Covers grants, the
-- lease fence and revoked owners, turns without a member message, owner
-- visibility, each action's state checks and stored identities, the review
-- check, the per-turn and per-day caps, replay of a step, and resolve_bot_card.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('b0730000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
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
-- Request id parity with src/lib/bots/request-id.ts
-- ===========================================================================
-- The same values are pinned in src/lib/bots/request-id.test.ts.
select is(internal.bot_step_uuid('wallie.bot-turn-message.v1', 'B0730000-0000-4000-8000-000000000001', 4),
  'e2b0defd-ba73-8d7a-a733-cf44857d3dea'::uuid, 'the message request id matches botTurnRequestId');
select is(internal.bot_step_uuid('wallie.bot-card-command.v1', pg_temp.id(1), 4),
  'd6cdc4a2-9f6e-8a5c-8782-d95dab5ead0d'::uuid, 'the command key uses its own namespace');
select is(internal.bot_step_uuid('wallie.bot-card-resolution.v1', pg_temp.id(1), 4),
  '811ffb99-074e-8362-bd58-ddecf512c0dd'::uuid, 'the resolution key uses its own namespace');

-- ===========================================================================
-- Fixture
-- ===========================================================================
-- W1 (101): 1 owner, 3 member, 5 member (deactivated later), 6 admin (a turn
-- woken without a member message). W2 (102): 4 owner.
insert into auth.users(id, email)
select pg_temp.id(n), 'bot-cards-' || n || '@example.test' from generate_series(1, 6) n;
insert into public.workspaces(id, slug, name) values
  (pg_temp.id(101), 'bot-cards-one', 'Bot cards one'),
  (pg_temp.id(102), 'bot-cards-two', 'Bot cards two');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active, full_name) values
  (pg_temp.id(1), pg_temp.id(101), pg_temp.id(1), 'human', 'owner', true, 'Owner One'),
  (pg_temp.id(3), pg_temp.id(101), pg_temp.id(3), 'human', 'member', true, 'Member Three'),
  (pg_temp.id(4), pg_temp.id(102), pg_temp.id(4), 'human', 'owner', true, null),
  (pg_temp.id(5), pg_temp.id(101), pg_temp.id(5), 'human', 'member', true, null),
  (pg_temp.id(6), pg_temp.id(101), pg_temp.id(6), 'human', 'admin', true, null);

set local role service_role;
select lives_ok($$select public.create_factory('b0730000-0000-4000-8000-000000000101',
  'b0730000-0000-4000-8000-000000000001', 'Payments', 'payments')$$, 'fixture: a second factory');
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

-- W1 default factory: #1 plan in review, #5 build in review, #7 build in review
-- with an open blocking request, #10 generating, #11 rejected with a queued
-- re-run, #12 failed, #13 failed with an exhausted budget, #14 archived, #15
-- approved, #16 canceled. #2 is in the payments factory. W2: #20.
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id,
  phase_status, archived_at) values
  (pg_temp.id(301), pg_temp.id(101), pg_temp.factory(101, 'default'), 1, E'Alpha\nlogin "fix"', 'p',
    pg_temp.id(201), pg_temp.id(211), 'in_progress', null),
  (pg_temp.id(302), pg_temp.id(101), pg_temp.factory(101, 'payments'), 2, 'Payments secret', 'p',
    pg_temp.id(202), pg_temp.id(212), 'in_progress', null),
  (pg_temp.id(305), pg_temp.id(101), pg_temp.factory(101, 'default'), 5, 'Build five', 'p',
    pg_temp.id(201), pg_temp.id(214), 'in_progress', null),
  (pg_temp.id(307), pg_temp.id(101), pg_temp.factory(101, 'default'), 7, 'Blocked seven', 'p',
    pg_temp.id(201), pg_temp.id(214), 'in_progress', null),
  (pg_temp.id(310), pg_temp.id(101), pg_temp.factory(101, 'default'), 10, 'Running ten', 'p',
    pg_temp.id(201), pg_temp.id(214), 'in_progress', null),
  (pg_temp.id(311), pg_temp.id(101), pg_temp.factory(101, 'default'), 11, 'Rerun eleven', 'p',
    pg_temp.id(201), pg_temp.id(214), 'rejected', null),
  (pg_temp.id(312), pg_temp.id(101), pg_temp.factory(101, 'default'), 12, 'Failed twelve', 'p',
    pg_temp.id(201), pg_temp.id(214), 'rejected', null),
  (pg_temp.id(313), pg_temp.id(101), pg_temp.factory(101, 'default'), 13, 'Exhausted thirteen', 'p',
    pg_temp.id(201), pg_temp.id(214), 'rejected', null),
  (pg_temp.id(314), pg_temp.id(101), pg_temp.factory(101, 'default'), 14, 'Archived fourteen', 'p',
    pg_temp.id(201), pg_temp.id(214), 'rejected', '2026-12-18 10:00:00.123456Z'),
  (pg_temp.id(315), pg_temp.id(101), pg_temp.factory(101, 'default'), 15, 'Approved fifteen', 'p',
    pg_temp.id(201), pg_temp.id(214), 'approved', null),
  (pg_temp.id(316), pg_temp.id(101), pg_temp.factory(101, 'default'), 16, 'Canceled sixteen', 'p',
    pg_temp.id(201), pg_temp.id(214), 'rejected', null),
  (pg_temp.id(320), pg_temp.id(102), pg_temp.factory(102, 'default'), 20, 'Foreign twenty', 'p',
    pg_temp.id(203), pg_temp.id(213), 'in_progress', null);
reset role;
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id,
  phase_status, execution_purpose)
values (pg_temp.id(309), pg_temp.id(101), pg_temp.factory(101, 'default'), -9, 'Benchmark nine', 'Trial',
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
  (pg_temp.id(409), pg_temp.id(101), pg_temp.id(309), pg_temp.id(214), 'build', 1, to_jsonb('Benchmark'::text));
update public.sessions s set phase_status = 'awaiting_review', current_artifact_id = a.id,
  current_artifact_version = a.version, artifact_review_revision = 4
from (values (301, 402), (305, 405), (307, 407), (309, 409)) pair(s_n, a_n)
join public.session_artifacts a on a.id = pg_temp.id(pair.a_n)
where s.id = pg_temp.id(pair.s_n);

-- Rows normally written by RPCs whose preconditions this fixture skips.
set local session_replication_role = replica;
insert into public.artifact_review_threads(workspace_id, session_id, artifact_id, stage_id, stage_slug, artifact_version,
  anchor, kind, status, author_member_id, author_label)
values (pg_temp.id(101), pg_temp.id(307), pg_temp.id(407), pg_temp.id(214), 'build', 1, '{}'::jsonb, 'blocking', 'open',
  pg_temp.id(1), 'Owner One');
update public.sessions set execution_exhaustion_code = 'repair_attempts', execution_exhausted_at = now()
where id = pg_temp.id(313);
set local session_replication_role = origin;
insert into public.agent_runs(id, workspace_id, session_id, run_type, model_provider, model_name, status,
  stage_id, stage_slug, stage_name, created_at) values
  (pg_temp.id(810), pg_temp.id(101), pg_temp.id(310), 'code', 'codex', 'fixture', 'running', pg_temp.id(214), 'build',
    'Build', '2026-12-18 09:00Z'),
  (pg_temp.id(811), pg_temp.id(101), pg_temp.id(311), 'code', 'codex', 'fixture', 'queued', pg_temp.id(214), 'build',
    'Build', '2026-12-18 09:00Z'),
  (pg_temp.id(812), pg_temp.id(101), pg_temp.id(312), 'code', 'codex', 'fixture', 'error', pg_temp.id(214), 'build',
    'Build', '2026-12-18 09:00Z'),
  (pg_temp.id(822), pg_temp.id(101), pg_temp.id(312), 'code', 'codex', 'fixture', 'success', pg_temp.id(214), 'build',
    'Build', '2026-12-18 08:00Z'),
  (pg_temp.id(813), pg_temp.id(101), pg_temp.id(313), 'code', 'codex', 'fixture', 'error', pg_temp.id(214), 'build',
    'Build', '2026-12-18 09:00Z'),
  (pg_temp.id(815), pg_temp.id(101), pg_temp.id(315), 'code', 'codex', 'fixture', 'error', pg_temp.id(214), 'build',
    'Build', '2026-12-18 09:00Z'),
  (pg_temp.id(816), pg_temp.id(101), pg_temp.id(316), 'code', 'codex', 'fixture', 'canceled', pg_temp.id(214), 'build',
    'Build', '2026-12-18 09:00Z');
reset role;

-- Bots and claimed turns.
create temp table claims(label text primary key, turn_id uuid, bot_id uuid, workspace_id uuid, owner_member_id uuid,
  wake_reason public.bot_turn_wake_reason, attempt_count integer, attempt_id uuid, lease_id uuid,
  lease_expires_at timestamptz, deadline_at timestamptz);
grant all on claims to service_role, authenticated;
create function pg_temp.post_and_claim(n integer, ws integer, label text) returns void language plpgsql as $$
begin
  perform pg_temp.login(n);
  set local role authenticated;
  perform public.post_bot_message((public.ensure_my_bot(pg_temp.id(ws))).id, 'Please act', gen_random_uuid());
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
-- Member 6's bot is woken by a session event only: its turn has no member message.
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
create function pg_temp.propose(label text, step integer, action text, session_number integer) returns jsonb
language sql as $$
  select public.propose_bot_session_action(c.turn_id, c.attempt_id, c.lease_id, $2,
    (select s.request_id from step_ids s where s.label = $1 and s.step = $2), $3, $4)
  from claims c where c.label = $1
$$;
create function pg_temp.card(message_id text) returns public.bot_messages language sql as $$
  select m.* from public.bot_messages m where m.id = message_id::uuid
$$;

-- ===========================================================================
-- Grants and begin_bot_turn
-- ===========================================================================
select ok(has_function_privilege('service_role', 'public.propose_bot_session_action(uuid,uuid,uuid,integer,uuid,text,integer,jsonb)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.propose_bot_session_action(uuid,uuid,uuid,integer,uuid,text,integer,jsonb)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.propose_bot_session_action(uuid,uuid,uuid,integer,uuid,text,integer,jsonb)', 'EXECUTE'),
  'only the service role proposes actions');
select ok(has_function_privilege('authenticated', 'public.resolve_bot_card(uuid,uuid,text,text,text)', 'EXECUTE')
    and not has_function_privilege('service_role', 'public.resolve_bot_card(uuid,uuid,text,text,text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.resolve_bot_card(uuid,uuid,text,text,text)', 'EXECUTE'),
  'only signed-in members resolve cards; the worker cannot');
select ok(bool_and(not has_function_privilege(role, signature, 'EXECUTE')),
  'the card helpers are not callable by API roles')
from unnest(array['authenticated', 'anon', 'service_role']) role
cross join unnest(array[
  'internal.bot_step_uuid(text,uuid,integer)',
  'internal.bot_turn_has_member_message(uuid)',
  'internal.bot_card_limits()',
  'internal.bot_card_text(text,integer)'
]::regprocedure[]) signature;
select ok(bool_and(proc.prosecdef and proc.proconfig @> array['search_path=""']),
  'both RPCs are security definer with an empty search_path')
from pg_proc proc
where proc.oid in ('public.propose_bot_session_action(uuid,uuid,uuid,integer,uuid,text,integer,jsonb)'::regprocedure,
  'public.resolve_bot_card(uuid,uuid,text,text,text)'::regprocedure);

select pg_temp.as_service();
set local role service_role;
select is((public.begin_bot_turn(turn_id, attempt_id, lease_id)->>'writes_allowed')::boolean, true,
  'a turn that answers the member may write') from claims where label = 'owner';
select is((public.begin_bot_turn(turn_id, attempt_id, lease_id)->>'writes_allowed')::boolean, false,
  'an event-woken turn may not') from claims where label = 'event';

-- ===========================================================================
-- Fence, arguments and turns without a member message
-- ===========================================================================
select throws_ok(format($$select public.propose_bot_session_action(%L, %L, %L, 0, %L, 'archive', 10)$$,
    c.turn_id, c.attempt_id, gen_random_uuid(), s.request_id),
  'PT409', 'Bot turn lease is no longer held.', 'a stale lease cannot propose')
from claims c join step_ids s on s.label = c.label and s.step = 0 where c.label = 'owner';
select throws_ok(format($$select public.propose_bot_session_action(%L, %L, %L, 0, %L, 'delete', 10)$$,
    c.turn_id, c.attempt_id, c.lease_id, s.request_id),
  '22023', 'Unknown session action.', 'an unknown action is invalid')
from claims c join step_ids s on s.label = c.label and s.step = 0 where c.label = 'owner';
select throws_ok(format($$select public.propose_bot_session_action(%L, %L, %L, 1, %L, 'archive', 10)$$,
    c.turn_id, c.attempt_id, c.lease_id, s.request_id),
  '22023', 'The message request id does not belong to this turn and step.',
  'the message request id must be the step''s own')
from claims c join step_ids s on s.label = c.label and s.step = 0 where c.label = 'owner';
select is(pg_temp.propose('event', 0, 'archive', 10), '{"status":"refused","code":"not_allowed_on_this_turn"}'::jsonb,
  'an event-woken turn cannot propose');

-- ===========================================================================
-- Visibility: not_found is the same for every session the owner cannot see
-- ===========================================================================
select is(pg_temp.propose('member', 0, 'archive', 2), '{"status":"refused","code":"not_found"}'::jsonb,
  'a session in a factory the member cannot access is not found');
select is(pg_temp.propose('member', 0, 'archive', 99), '{"status":"refused","code":"not_found"}'::jsonb,
  'the same as a missing session');
select is(pg_temp.propose('member', 0, 'archive', 20), '{"status":"refused","code":"not_found"}'::jsonb,
  'and as another workspace''s session');
select is(pg_temp.propose('member', 0, 'archive', -9), '{"status":"refused","code":"not_found"}'::jsonb,
  'and as a benchmark session');
select is(pg_temp.propose('foreign', 0, 'archive', 1), '{"status":"refused","code":"not_found"}'::jsonb,
  'another workspace''s bot cannot name this workspace''s #1');

-- ===========================================================================
-- State checks per action (refusals append nothing)
-- ===========================================================================
create temp table refusals(label text, action text, session_number integer, expected jsonb);
insert into refusals values
  ('member', 'approve', 1, '{"status":"refused","code":"not_allowed","reason":"not_an_approver"}'),
  ('member', 'approve', 7, '{"status":"refused","code":"invalid_state","reason":"blocking_feedback_open"}'),
  ('member', 'approve', 10, '{"status":"refused","code":"invalid_state","reason":"not_awaiting_review"}'),
  ('member', 'approve', 14, '{"status":"refused","code":"invalid_state","reason":"archived"}'),
  ('member', 'retry', 10, '{"status":"refused","code":"invalid_state","reason":"run_active"}'),
  ('member', 'retry', 5, '{"status":"refused","code":"invalid_state","reason":"latest_run_not_failed"}'),
  ('member', 'retry', 13, '{"status":"refused","code":"budget_exhausted","reason":"repair_attempts"}'),
  ('member', 'retry', 14, '{"status":"refused","code":"invalid_state","reason":"archived"}'),
  ('member', 'retry', 15, '{"status":"refused","code":"invalid_state","reason":"approved"}'),
  ('member', 'cancel', 12, '{"status":"refused","code":"invalid_state","reason":"nothing_running"}'),
  ('member', 'cancel', 14, '{"status":"refused","code":"invalid_state","reason":"archived"}'),
  ('member', 'archive', 14, '{"status":"refused","code":"invalid_state","reason":"already_archived"}'),
  ('member', 'unarchive', 12, '{"status":"refused","code":"invalid_state","reason":"not_archived"}');
grant select on refusals to service_role;
select is(pg_temp.propose(r.label, 0, r.action, r.session_number), r.expected,
  format('%s of #%s is refused: %s', r.action, r.session_number, r.expected->>'reason'))
from refusals r;
select is((select count(*)::integer from public.bot_messages m join claims c on c.bot_id = m.bot_id
  where c.label = 'member' and m.kind = 'card'), 0, 'refusals append no card');

-- ===========================================================================
-- Accepted proposals and the identities they store
-- ===========================================================================
create temp table proposed(label text, step integer, result jsonb);
grant all on proposed to service_role;
insert into proposed select 'owner', 0, pg_temp.propose('owner', 0, 'approve', 1);
select is((select result->>'status' from proposed where step = 0), 'confirmation_requested',
  'the owner may propose approving the plan');
reset role;
select ok((select m.author = 'bot' and m.kind = 'card' and m.turn_id = c.turn_id
    and m.request_id = (select request_id from step_ids where label = 'owner' and step = 0)
    and m.body_md = 'Approve the Plan stage (version 2) of #1 "Alpha login "fix"".'
    and m.payload @> jsonb_build_object('card', 'session_action', 'version', 1, 'action', 'approve', 'step', 0,
      'request_id', internal.bot_step_uuid('wallie.bot-card-command.v1', c.turn_id, 0),
      'resolution_request_id', internal.bot_step_uuid('wallie.bot-card-resolution.v1', c.turn_id, 0),
      'session', jsonb_build_object('id', pg_temp.id(301), 'number', 1, 'title', E'Alpha\nlogin "fix"',
        'path', '/w/bot-cards-one/sessions/1', 'workspace_id', pg_temp.id(101),
        'factory_id', pg_temp.factory(101, 'default')),
      'expected', jsonb_build_object('stage_id', pg_temp.id(211), 'stage_slug', 'plan', 'stage_name', 'Plan',
        'artifact_id', pg_temp.id(402), 'artifact_version', 2, 'review_revision', 4))
    and (m.payload->>'expires_at')::timestamptz between now() + interval '23 hours 59 minutes'
      and clock_timestamp() + interval '24 hours'
    and (select result->'card'->>'message_id' from proposed where step = 0) = m.id::text
    from public.bot_messages m join claims c on c.label = 'owner'
    where m.id = (select (result->'card'->>'message_id')::uuid from proposed where step = 0)),
  'the approve card stores the sentence, the keys and the exact stage, artifact, version and review revision');
set local role service_role;

insert into proposed select 'owner', 1, pg_temp.propose('owner', 1, 'retry', 12);
select ok((pg_temp.card(result->'card'->>'message_id')).payload->'expected'
    = jsonb_build_object('run_id', pg_temp.id(812), 'run_status', 'error', 'stage_slug', 'build', 'stage_name', 'Build')
    and (pg_temp.card(result->'card'->>'message_id')).body_md = 'Retry the failed Build run of #12 "Failed twelve".',
  'retry stores the latest failed run') from proposed where step = 1;
insert into proposed select 'owner', 2, pg_temp.propose('owner', 2, 'cancel', 10);
select ok((pg_temp.card(result->'card'->>'message_id')).payload->'expected'
    = jsonb_build_object('run_id', pg_temp.id(810), 'cancel_via', 'session', 'stage_slug', 'build', 'stage_name', 'Build'),
  'cancel of a generating session goes through the session command') from proposed where step = 2;

-- The fourth card of the turn is over the per-turn cap.
select is(pg_temp.propose('owner', 3, 'archive', 10),
  '{"status":"refused","code":"limit_reached","reason":"per_turn","limit":3}'::jsonb, 'at most 3 cards per turn');

-- Replaying a stored step returns the stored card, even after the session changed.
select pg_temp.as_service();
reset role;
update public.sessions set artifact_review_revision = 5 where id = pg_temp.id(301);
create temp table counts as select count(*) as n from public.bot_messages m join claims c on c.bot_id = m.bot_id
  where c.label = 'owner';
grant select on counts to service_role;
set local role service_role;
select is(pg_temp.propose('owner', 0, 'approve', 1)->'card', (select result->'card' from proposed where step = 0),
  'replaying a step returns the stored card');
select ok((pg_temp.propose('owner', 0, 'approve', 1)->>'replayed')::boolean, 'and says it was replayed');
select is((select count(*) from public.bot_messages m join claims c on c.bot_id = m.bot_id where c.label = 'owner'),
  (select n from counts), 'and appends nothing');
select throws_ok(format($$select public.propose_bot_session_action(%L, %L, %L, 0, %L, 'archive', 1)$$,
    c.turn_id, c.attempt_id, c.lease_id, s.request_id),
  'P0005', null, 'a stored step with a different action is a conflict')
from claims c join step_ids s on s.label = c.label and s.step = 0 where c.label = 'owner';

-- The member: archive with running work, unarchive, cancel of a queued re-run,
-- retry of a canceled run, approve of a stage anyone may approve.
select ok((select payload->'expected' = jsonb_build_object('archived_at', null, 'run_id', pg_temp.id(810))
    and body_md = 'Archive #10 "Running ten". This also stops its running work.'
    from pg_temp.card(pg_temp.propose('member', 0, 'archive', 10)->'card'->>'message_id')),
  'archive names the running work it stops');
select ok((select payload->'expected' = jsonb_build_object('archived_at', '2026-12-18T10:00:00.123456+00:00')
    and body_md = 'Unarchive #14 "Archived fourteen".'
    from pg_temp.card(pg_temp.propose('member', 1, 'unarchive', 14)->'card'->>'message_id')),
  'unarchive stores the exact archived_at');
select ok((select payload->'expected' = jsonb_build_object('run_id', pg_temp.id(811), 'cancel_via', 'run',
      'stage_slug', 'build', 'stage_name', 'Build')
    from pg_temp.card(pg_temp.propose('member', 2, 'cancel', 11)->'card'->>'message_id')),
  'cancel of a re-run queued after a rejection goes through the run');
reset role;

-- Per day: 29 cards in the last 24 hours plus one older; the next card is the 30th.
create temp table old_turn(id uuid, bot_id uuid);
with inserted as (
  insert into public.bot_turns(bot_id, workspace_id, wake_reason, status, attempt_count, finished_at)
  select bot_id, workspace_id, 'user_message', 'succeeded', 1, now() - interval '2 days' from claims where label = 'owner'
  returning id, bot_id
) insert into old_turn select * from inserted;
select ok(count(*) = 27, 'fixture: earlier cards')
from old_turn t cross join generate_series(1, 27) n
cross join lateral internal.append_bot_message((select b from public.bots b where b.id = t.bot_id), t.id,
  ('b0730000-0000-4000-9000-' || lpad(n::text, 12, '0'))::uuid, 'bot', 'card', 'Earlier card', '{}'::jsonb) appended;
set local session_replication_role = replica;
update public.bot_messages set created_at = now() - interval '25 hours'
where id = (select m.id from public.bot_messages m join old_turn t on t.id = m.turn_id order by m.sequence limit 1);
set local session_replication_role = origin;
-- 3 cards of this turn + 26 recent earlier ones = 29 in the window. A new turn for the next card.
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
select is(pg_temp.propose('owner2', 0, 'archive', 12)->>'status', 'confirmation_requested',
  'the 30th card in 24 hours is allowed');
select is(pg_temp.propose('owner2', 1, 'archive', 5),
  '{"status":"refused","code":"limit_reached","reason":"per_day","limit":30}'::jsonb,
  'the 31st is refused');
reset role;

-- ===========================================================================
-- Revoked owner
-- ===========================================================================
update public.workspace_members set is_active = false where id = pg_temp.id(5);
select pg_temp.as_service();
set local role service_role;
select throws_ok(format($$select public.propose_bot_session_action(%L, %L, %L, 0, %L, 'archive', 10)$$,
    c.turn_id, c.attempt_id, c.lease_id, s.request_id),
  '42501', 'The bot''s owner no longer has access.', 'an inactive owner''s bot cannot propose')
from claims c join step_ids s on s.label = c.label and s.step = 0 where c.label = 'revoked';
reset role;

-- ===========================================================================
-- resolve_bot_card
-- ===========================================================================
create temp table card_ids as select label, (result->'card'->>'message_id')::uuid as id, step from proposed;
grant select on card_ids to authenticated, service_role;
create temp table bot_ids as select label, bot_id from claims;
grant select on bot_ids to authenticated, service_role;
create temp table turn_count as select count(*) as n from public.bot_turns t join claims c on c.bot_id = t.bot_id
  where c.label = 'owner';
grant select on turn_count to authenticated;

select pg_temp.login(1);
set local role authenticated;
create temp table resolved on commit drop as
select public.resolve_bot_card((select bot_id from bot_ids where label = 'owner'),
  (select id from card_ids where step = 0), 'confirmed') as notice;
select ok((select (notice).author = 'system' and (notice).kind = 'notice' and (notice).turn_id is null
    and (notice).request_id = (select (payload->>'resolution_request_id')::uuid from public.bot_messages
      where id = (select id from card_ids where step = 0))
    and (notice).payload = jsonb_build_object('code', 'card_resolved',
      'card_message_id', (select id from card_ids where step = 0), 'outcome', 'confirmed', 'result_code', null)
    from resolved), 'the owner confirms a card: a system notice keyed by the resolution id');
select is((public.resolve_bot_card((select bot_id from bot_ids where label = 'owner'),
    (select id from card_ids where step = 0), 'confirmed')).id, (select (notice).id from resolved),
  'resolving again returns the stored notice');
select throws_ok(format($$select public.resolve_bot_card(%L, %L, 'dismissed')$$,
    (select bot_id from bot_ids where label = 'owner'), (select id from card_ids where step = 0)),
  'P0005', 'This card was already resolved differently.', 'a different outcome is refused');
select throws_ok(format($$select public.resolve_bot_card(%L, %L, 'confirmed', 'stale')$$,
    (select bot_id from bot_ids where label = 'owner'), (select id from card_ids where step = 0)),
  'P0005', 'This card was already resolved differently.', 'and so is a different code');
select ok((public.resolve_bot_card((select bot_id from bot_ids where label = 'owner'),
    (select id from card_ids where step = 1), 'failed', 'stale_version')).payload->>'result_code' = 'stale_version',
  'a failed outcome keeps its code');
select throws_ok(format($$select public.resolve_bot_card(%L, %L, 'approved')$$,
    (select bot_id from bot_ids where label = 'owner'), (select id from card_ids where step = 2)),
  '22023', null, 'an unknown outcome is invalid');
select throws_ok(format($$select public.resolve_bot_card(%L, %L, 'failed', 'Not A Code')$$,
    (select bot_id from bot_ids where label = 'owner'), (select id from card_ids where step = 2)),
  '22023', null, 'a result code is a short code');
select throws_ok(format($$select public.resolve_bot_card(%L, %L, 'dismissed')$$,
    (select bot_id from bot_ids where label = 'owner'), gen_random_uuid()),
  'P0002', 'Card not found.', 'a message that is not one of the bot''s cards is not found');
select is((select count(*) from public.bot_turns t join bot_ids b on b.bot_id = t.bot_id where b.label = 'owner'),
  (select n from turn_count), 'resolving enqueues no turn');
reset role;

select pg_temp.login(3);
set local role authenticated;
select throws_ok(format($$select public.resolve_bot_card(%L, %L, 'dismissed')$$,
    (select bot_id from bot_ids where label = 'owner'), (select id from card_ids where step = 2)),
  '42501', 'Bot is unavailable.', 'another member cannot resolve the owner''s card');
select throws_ok(format($$select public.resolve_bot_card(%L, %L, 'dismissed')$$,
    (select bot_id from bot_ids where label = 'member'), (select id from card_ids where step = 2)),
  'P0002', 'Card not found.', 'nor through their own bot');
reset role;
select pg_temp.login(4);
set local role authenticated;
select throws_ok(format($$select public.resolve_bot_card(%L, %L, 'dismissed')$$,
    (select bot_id from bot_ids where label = 'owner'), (select id from card_ids where step = 2)),
  '42501', 'Bot is unavailable.', 'another workspace cannot resolve it');
reset role;
select pg_temp.as_service();
set local role service_role;
select throws_ok(format($$select public.resolve_bot_card(%L, %L, 'dismissed')$$,
    (select bot_id from bot_ids where label = 'owner'), (select id from card_ids where step = 2)),
  '42501', null, 'the service role cannot resolve cards');
reset role;

-- An archived bot keeps its stored resolutions but takes no new ones.
update public.bots set status = 'archived' where id = (select bot_id from claims where label = 'owner');
select pg_temp.login(1);
set local role authenticated;
select is((public.resolve_bot_card((select bot_id from bot_ids where label = 'owner'),
    (select id from card_ids where step = 0), 'confirmed')).payload->>'outcome', 'confirmed',
  'a stored resolution still replays on an archived bot');
select throws_ok(format($$select public.resolve_bot_card(%L, %L, 'dismissed')$$,
    (select bot_id from bot_ids where label = 'owner'), (select id from card_ids where step = 2)),
  'P0003', 'Bot is archived.', 'an archived bot takes no new resolution');
reset role;

select * from finish();
rollback;
