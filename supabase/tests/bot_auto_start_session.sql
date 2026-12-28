-- Auto-start of a new-session card (migration 20261225190400_bot_auto_start_session,
-- docs/architecture/bots.md). After propose_bot_session_action stores a
-- new_session card, start_bot_new_session creates the session as the bot owner
-- and settles the card. Covers grants, the lease fence, member-message turns
-- only, factory refusals, digest mismatch, idempotent replay, the stored
-- session path, cards the member resolved first, and a start resumed by the
-- turn's next attempt. The race with an open dismissal is in
-- bot_auto_start_session_concurrency.sql.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.login(user_id uuid) returns void language sql as $$
  select set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claim.sub', user_id::text, true);
$$;
create function pg_temp.as_service() returns void language sql as $$
  select set_config('request.jwt.claim.role', 'service_role', true),
    set_config('request.jwt.claim.sub', '', true);
$$;

select ok(has_function_privilege('service_role',
    'public.start_bot_new_session(uuid,uuid,uuid,uuid,text,text,text)', 'EXECUTE')
  and not has_function_privilege('authenticated',
    'public.start_bot_new_session(uuid,uuid,uuid,uuid,text,text,text)', 'EXECUTE')
  and not has_function_privilege('anon',
    'public.start_bot_new_session(uuid,uuid,uuid,uuid,text,text,text)', 'EXECUTE'),
  'only the service role may start a bot new session');

-- Owner of acme-corp: default factory, no published definition, a default pipeline.
select pg_temp.login('a1b2c3d4-0001-4000-8000-000000000001');
set local role authenticated;
select ok((public.ensure_my_bot('b1b2c3d4-0001-4000-8000-000000000001')).id is not null,
  'fixture: the owner has a bot');
select public.post_bot_message(
  (public.ensure_my_bot('b1b2c3d4-0001-4000-8000-000000000001')).id,
  'Start a session to add CSV export.',
  gen_random_uuid());
reset role;

select pg_temp.as_service();
set local role service_role;
create temp table claim as select * from public.claim_bot_turn();
grant select on claim to service_role;
select is((select count(*)::integer from claim where turn_id is not null), 1,
  'fixture: the owner turn is claimed');
reset role;
create temp table step0 as
select internal.bot_step_uuid('wallie.bot-turn-message.v1', turn_id, 0) as request_id from claim;
grant select on step0 to service_role;
select pg_temp.as_service();
set local role service_role;

create temp table proposed as
select public.propose_bot_session_action(
  (select turn_id from claim), (select attempt_id from claim), (select lease_id from claim),
  0, (select request_id from step0),
  'create_session', null, '{"factory":"default","prompt":"Add a CSV export of the sessions list."}'
) as body;
grant select on proposed to service_role;
select is((select body->>'status' from proposed), 'confirmation_requested',
  'proposing a new session stores the card');

create temp table started as
select public.start_bot_new_session(
  (select turn_id from claim), (select attempt_id from claim), (select lease_id from claim),
  ((select body from proposed)->'card'->>'message_id')::uuid,
  'CSV export of sessions'
) as body;
grant select on started to service_role;

select is((select body->>'status' from started), 'started',
  'the worker starts the session from the card');
select ok((select (body->'session'->>'number')::integer from started) > 0,
  'the start result names the new session number');
select is((select body->'session'->>'path' from started),
  '/w/acme-corp/sessions/' || (select body->'session'->>'number' from started),
  'the start result carries the relative session path');

select is((
  select payload->>'outcome' from public.bot_messages
  where bot_id = (select bot_id from claim) and payload->>'code' = 'card_resolved'
  order by sequence desc limit 1
), 'confirmed', 'the card is resolved as confirmed');
select is((
  select payload->>'session_path' from public.bot_messages
  where bot_id = (select bot_id from claim) and payload->>'code' = 'card_resolved'
  order by sequence desc limit 1
), (select body->'session'->>'path' from started),
  'the resolution stores the session path for a reload');

select is((
  select public.start_bot_new_session(
    (select turn_id from claim), (select attempt_id from claim), (select lease_id from claim),
    ((select body from proposed)->'card'->>'message_id')::uuid,
    'CSV export of sessions'
  )->>'status'
), 'started', 'replaying the start returns the same session');
select is((
  select count(*)::integer from public.sessions session
  join public.workspaces workspace on workspace.id = session.workspace_id
  where workspace.slug = 'acme-corp'
    and session.prompt_md = 'Add a CSV export of the sessions list.'
), 1, 'a replay does not create a second session');

-- Cards the member resolves themselves before the worker starts them.
create function pg_temp.propose_step(p_step integer, p_prompt text) returns uuid language sql as $$
  select (public.propose_bot_session_action(claim.turn_id, claim.attempt_id, claim.lease_id, p_step,
    internal.bot_step_uuid('wallie.bot-turn-message.v1', claim.turn_id, p_step), 'create_session', null,
    jsonb_build_object('factory', 'default', 'prompt', p_prompt))->'card'->>'message_id')::uuid
  from claim
$$;
create function pg_temp.start_card(p_card uuid) returns jsonb language sql as $$
  select public.start_bot_new_session(claim.turn_id, claim.attempt_id, claim.lease_id, p_card) from claim
$$;
reset role;
-- Room for these cards in one turn; the limit itself is covered by bot_action_cards.sql.
create or replace function internal.bot_card_limits(out per_turn integer, out per_rolling_day integer)
    language sql immutable set search_path to '' as 'select 10, 30';
create temp table raced as
select pg_temp.propose_step(1, 'Dismissed first.') as dismissed, pg_temp.propose_step(2, 'Confirmed first.') as confirmed,
  pg_temp.propose_step(3, 'Unconfirmed first.') as unconfirmed;
grant select on raced to authenticated, service_role;

select pg_temp.login('a1b2c3d4-0001-4000-8000-000000000001');
set local role authenticated;
select is((public.resolve_bot_card((public.ensure_my_bot('b1b2c3d4-0001-4000-8000-000000000001')).id,
  (select dismissed from raced), 'dismissed')).payload->>'outcome', 'dismissed', 'fixture: the member dismisses a card');
select is((public.resolve_bot_card((public.ensure_my_bot('b1b2c3d4-0001-4000-8000-000000000001')).id,
  (select unconfirmed from raced), 'failed', 'unconfirmed')).payload->>'result_code', 'unconfirmed',
  'fixture: the member''s Confirm of another card has an unknown outcome');
reset role;
select pg_temp.as_service();
select is(pg_temp.start_card((select dismissed from raced)),
  '{"status":"refused","code":"invalid_state","reason":"dismissed"}'::jsonb, 'a dismissed card does not start');
select is(pg_temp.start_card((select unconfirmed from raced)),
  '{"status":"refused","code":"unconfirmed","reason":"unconfirmed"}'::jsonb,
  'a card whose outcome the member could not confirm is not started again');
select is((select count(*)::integer from public.sessions
  where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
    and prompt_md in ('Dismissed first.', 'Unconfirmed first.')), 0, 'neither card created a session');

-- The member's Confirm: POST /api/sessions sends the card's request id under its own input hash.
create temp table member_session as
select created.session_number from public.bot_messages card, lateral public.create_session_command_once(
  'b1b2c3d4-0001-4000-8000-000000000001', 'c1b2c3d4-0001-4000-8000-000000000001',
  (card.payload->>'request_id')::uuid, repeat('a', 64), null, 'Confirmed by the member', 'Confirmed first.',
  'codex', 'fixture-model', '{}'::uuid[], null, null,
  internal.bot_default_github_repository_id('b1b2c3d4-0001-4000-8000-000000000001')) created
where card.id = (select confirmed from raced);
select is(pg_temp.start_card((select confirmed from raced))->'session',
  (select jsonb_build_object('number', session_number, 'title', 'Confirmed by the member',
    'path', '/w/acme-corp/sessions/' || session_number) from member_session),
  'a card the member confirmed first reports their session');
select is((select count(*)::integer from public.bot_messages card join public.bot_messages resolution
  on resolution.bot_id = card.bot_id and resolution.request_id = (card.payload->>'resolution_request_id')::uuid
  where card.id = (select confirmed from raced)), 0, 'and leaves the outcome to the member''s browser');
select pg_temp.login('a1b2c3d4-0001-4000-8000-000000000001');
set local role authenticated;
select is((public.resolve_bot_card((public.ensure_my_bot('b1b2c3d4-0001-4000-8000-000000000001')).id,
  (select confirmed from raced), 'confirmed')).payload->>'outcome', 'confirmed', 'which can still record it');
reset role;
select pg_temp.as_service();
select is(pg_temp.start_card((select confirmed from raced))->'session'->'number',
  (select to_jsonb(session_number) from member_session), 'the recorded confirmation still names their session');

-- A worker that stopped after storing the card: the turn's next attempt starts it.
create temp table interrupted as select pg_temp.propose_step(4, 'Interrupted start.') as card;
update public.bot_turns set lease_expires_at = clock_timestamp() - interval '1 second'
where id = (select turn_id from claim);
select is(internal.recover_expired_bot_turns(1), 1, 'fixture: the expired turn is requeued');
create temp table reclaim as select * from public.claim_bot_turn();
select ok((select reclaim.turn_id = claim.turn_id and reclaim.attempt_id <> claim.attempt_id from reclaim, claim),
  'fixture: another worker claims the interrupted turn');
update claim set attempt_id = reclaim.attempt_id, lease_id = reclaim.lease_id from reclaim;
select is(pg_temp.start_card((select card from interrupted))->>'status', 'started',
  'the next attempt starts the session of the stored card');
select results_eq($$
  select session.prompt_md, attribution.source
  from internal.factory_request_attribution attribution join public.sessions session on session.id = attribution.session_id
  where session.workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
    and session.prompt_md in ('Add a CSV export of the sessions list.', 'Confirmed first.', 'Interrupted start.')
  order by session.prompt_md$$,
  $$values ('Add a CSV export of the sessions list.', 'bot'), ('Confirmed first.', 'browser'), ('Interrupted start.', 'bot')$$,
  'sessions the worker starts are named bot, and one the member confirmed stays a browser request');
set local role service_role;

select throws_ok(
  format($$select public.start_bot_new_session(%L, %L, %L, %L)$$,
    (select turn_id from claim), gen_random_uuid(), (select lease_id from claim),
    ((select body from proposed)->'card'->>'message_id')::uuid),
  'PT409', 'Bot turn lease is no longer held.',
  'a lost lease cannot start a session');

select ok(public.finish_bot_turn(
  (select turn_id from claim), (select attempt_id from claim), (select lease_id from claim),
  'succeeded', 1, 1, 0.001), 'fixture: the owner turn finishes');
reset role;

-- Event-woken turn: no member message, so start is refused.
select pg_temp.login('a1b2c3d4-0002-4000-8000-000000000002');
set local role authenticated;
select ok((public.ensure_my_bot('b1b2c3d4-0001-4000-8000-000000000001')).id is not null,
  'fixture: the member has a bot');
reset role;
select ok(internal.enqueue_bot_turn(bot, 'session_event') is not null, 'fixture: an event-woken turn')
from public.bots bot
where bot.owner_member_id = 'c1b2c3d4-0002-4000-8000-000000000002';
select pg_temp.as_service();
set local role service_role;
create temp table event_claim as select * from public.claim_bot_turn();
grant select on event_claim to service_role;
select is(
  public.start_bot_new_session(
    (select turn_id from event_claim), (select attempt_id from event_claim),
    (select lease_id from event_claim), gen_random_uuid()
  ),
  '{"status":"refused","code":"not_allowed_on_this_turn"}'::jsonb,
  'a brief turn cannot start a session');
select ok(public.finish_bot_turn(
  (select turn_id from event_claim), (select attempt_id from event_claim),
  (select lease_id from event_claim), 'succeeded', 1, 1, 0.001),
  'fixture: the event turn finishes');
reset role;

-- Propose on a factory with a published definition, then change the digest.
set local role service_role;
select public.create_factory(
  'b1b2c3d4-0001-4000-8000-000000000001',
  'a1b2c3d4-0001-4000-8000-000000000001',
  'Platform', 'platform');
reset role;
create temp table platform as
select id from public.factories
where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001' and slug = 'platform';
grant select on platform to service_role;
set local session_replication_role = replica;
insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json,
  canonical_digest, created_by)
values ('b1b2c3d4-0001-4000-8000-000000000901', 'b1b2c3d4-0001-4000-8000-000000000001',
  (select id from platform), 1, '{"v":1}',
  encode(sha256(convert_to('{"v":1}', 'UTF8')), 'hex'), 'a1b2c3d4-0001-4000-8000-000000000001');
insert into public.factory_definition_activations(workspace_id, factory_id, revision_id, activation_number, created_by)
values ('b1b2c3d4-0001-4000-8000-000000000001', (select id from platform),
  'b1b2c3d4-0001-4000-8000-000000000901', 1, 'a1b2c3d4-0001-4000-8000-000000000001');
set local session_replication_role = origin;

select pg_temp.login('a1b2c3d4-0001-4000-8000-000000000001');
set local role authenticated;
select public.post_bot_message(
  (public.ensure_my_bot('b1b2c3d4-0001-4000-8000-000000000001')).id,
  'Start a platform session.',
  gen_random_uuid());
reset role;
select pg_temp.as_service();
set local role service_role;
create temp table claim2 as select * from public.claim_bot_turn();
grant select on claim2 to service_role;
reset role;
create temp table step2 as
select internal.bot_step_uuid('wallie.bot-turn-message.v1', turn_id, 0) as request_id from claim2;
grant select on step2 to service_role;
select pg_temp.as_service();
set local role service_role;
create temp table proposed2 as
select public.propose_bot_session_action(
  (select turn_id from claim2), (select attempt_id from claim2), (select lease_id from claim2),
  0, (select request_id from step2),
  'create_session', null, '{"factory":"platform","prompt":"Do the work."}'
) as body;
grant select on proposed2 to service_role;
select is((select body->>'status' from proposed2), 'confirmation_requested',
  'a factory with a published definition can be proposed');

reset role;
set local session_replication_role = replica;
insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json,
  canonical_digest, created_by)
values ('b1b2c3d4-0001-4000-8000-000000000902', 'b1b2c3d4-0001-4000-8000-000000000001',
  (select id from platform), 1, '{"v":2}',
  encode(sha256(convert_to('{"v":2}', 'UTF8')), 'hex'), 'a1b2c3d4-0001-4000-8000-000000000001');
insert into public.factory_definition_activations(workspace_id, factory_id, revision_id, activation_number, created_by)
values ('b1b2c3d4-0001-4000-8000-000000000001', (select id from platform),
  'b1b2c3d4-0001-4000-8000-000000000902', 2, 'a1b2c3d4-0001-4000-8000-000000000001');
set local session_replication_role = origin;
select pg_temp.as_service();
set local role service_role;
select is(
  public.start_bot_new_session(
    (select turn_id from claim2), (select attempt_id from claim2), (select lease_id from claim2),
    ((select body from proposed2)->'card'->>'message_id')::uuid
  )->>'code',
  'session_options_changed',
  'a digest change after the card refuses the start');
select is((
  select payload->>'result_code' from public.bot_messages
  where bot_id = (select bot_id from claim2) and payload->>'code' = 'card_resolved'
  order by sequence desc limit 1
), 'session_options_changed', 'the refused start settles the card as failed');
select ok(public.finish_bot_turn(
  (select turn_id from claim2), (select attempt_id from claim2), (select lease_id from claim2),
  'succeeded', 1, 1, 0.001), 'fixture: the digest-mismatch turn finishes');
reset role;

-- Propose, then archive the factory before start.
select pg_temp.login('a1b2c3d4-0001-4000-8000-000000000001');
set local role authenticated;
select public.post_bot_message(
  (public.ensure_my_bot('b1b2c3d4-0001-4000-8000-000000000001')).id,
  'Start another platform session.',
  gen_random_uuid());
reset role;
select pg_temp.as_service();
set local role service_role;
create temp table claim3 as select * from public.claim_bot_turn();
grant select on claim3 to service_role;
reset role;
create temp table step3 as
select internal.bot_step_uuid('wallie.bot-turn-message.v1', turn_id, 0) as request_id from claim3;
grant select on step3 to service_role;
select pg_temp.as_service();
set local role service_role;
create temp table proposed3 as
select public.propose_bot_session_action(
  (select turn_id from claim3), (select attempt_id from claim3), (select lease_id from claim3),
  0, (select request_id from step3),
  'create_session', null, '{"factory":"platform","prompt":"Do more work."}'
) as body;
grant select on proposed3 to service_role;
select is((select body->>'status' from proposed3), 'confirmation_requested',
  'a live factory can still be proposed before archive');
reset role;
update public.factories set status = 'archived', archived_at = now()
where id = (select id from platform);
select pg_temp.as_service();
set local role service_role;
select is(
  public.start_bot_new_session(
    (select turn_id from claim3), (select attempt_id from claim3), (select lease_id from claim3),
    ((select body from proposed3)->'card'->>'message_id')::uuid
  )->>'code',
  'factory_archived',
  'an archived factory refuses the start');
select is((
  select payload->>'result_code' from public.bot_messages
  where bot_id = (select bot_id from claim3) and payload->>'code' = 'card_resolved'
  order by sequence desc limit 1
), 'factory_archived', 'the archived-factory start settles the card as failed');

select * from finish();
rollback;
