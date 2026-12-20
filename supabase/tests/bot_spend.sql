-- Bot spend (migration 20261220204400_bot_spend, docs/architecture/bots.md,
-- "Spend"): the usage ledger (begin_bot_model_call and record_bot_model_call
-- under the lease fence, idempotency, rows that survive a lost lease and
-- usage recorded after it), the
-- workspace's limits (owner/admin only, expected revision, bounds, deleting
-- workspace), enforcement in begin_bot_model_call (sums across a member's
-- bots, the rolling window's edges, unset/set/exceeded, null cost, the call
-- cap, retry_at, other members and workspaces unaffected), get_bot_usage and
-- get_my_bot_spend from the ledger, and the owners' aggregate view
-- (non-admins get nothing, admins get amounts and no content).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('b0760000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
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
-- W1 (101): 1 owner, 2 member with two bots, 3 admin, 5 member (deactivated
-- later), 6 member who never calls. W2 (102): 4 owner.
insert into auth.users(id, email)
select pg_temp.id(n), 'bot-spend-' || n || '@example.test' from generate_series(1, 6) n;
insert into public.workspaces(id, slug, name) values
  (pg_temp.id(101), 'bot-spend-one', 'Bot spend one'),
  (pg_temp.id(102), 'bot-spend-two', 'Bot spend two');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active, full_name, username) values
  (pg_temp.id(1), pg_temp.id(101), pg_temp.id(1), 'human', 'owner', true, 'Owner One', null),
  (pg_temp.id(2), pg_temp.id(101), pg_temp.id(2), 'human', 'member', true, '  ', 'member-two'),
  (pg_temp.id(3), pg_temp.id(101), pg_temp.id(3), 'human', 'admin', true, 'Admin Three', null),
  (pg_temp.id(4), pg_temp.id(102), pg_temp.id(4), 'human', 'owner', true, 'Owner Four', null),
  (pg_temp.id(5), pg_temp.id(101), pg_temp.id(5), 'human', 'member', true, 'Member Five', null),
  (pg_temp.id(6), pg_temp.id(101), pg_temp.id(6), 'human', 'member', true, 'Member Six', null);

-- Member 2's second bot, as the schema allows (non-default), with content the
-- workspace view must never show.
insert into public.bots(id, workspace_id, owner_member_id, name, is_default, instructions_md) values
  (pg_temp.id(202), pg_temp.id(101), pg_temp.id(2), 'Secret Project Bot', false, 'PRIVATE-INSTRUCTIONS-XYZ');

create temp table claims(label text primary key, turn_id uuid, bot_id uuid, workspace_id uuid, owner_member_id uuid,
  wake_reason public.bot_turn_wake_reason, attempt_count integer, attempt_id uuid, lease_id uuid,
  lease_expires_at timestamptz, deadline_at timestamptz);
grant all on claims to service_role, authenticated;
-- Posts a message to the member's bot (its default bot unless named) and claims its turn.
create function pg_temp.post_and_claim(n integer, ws integer, label text, bot uuid default null)
returns void language plpgsql as $$
begin
  perform pg_temp.login(n);
  set local role authenticated;
  perform public.post_bot_message(coalesce(bot, (public.ensure_my_bot(pg_temp.id(ws))).id),
    'PRIVATE-MESSAGE-' || label, gen_random_uuid());
  reset role;
  perform pg_temp.as_service();
  set local role service_role;
  insert into claims select label, * from public.claim_bot_turn();
  reset role;
end;
$$;
select pg_temp.post_and_claim(1, 101, 'owner');
select pg_temp.post_and_claim(2, 101, 'two_a');
select pg_temp.post_and_claim(2, 101, 'two_b', pg_temp.id(202));
select pg_temp.post_and_claim(4, 102, 'foreign');
select pg_temp.post_and_claim(5, 101, 'five');
select is((select count(*)::integer from claims where turn_id is not null), 5, 'fixture: each bot has a claimed turn');
select is((select bot_id from claims where label = 'two_b'), pg_temp.id(202), 'fixture: two_b runs member 2''s second bot');
-- A note on member 2's default bot, which the workspace view must never show.
insert into public.bot_notes(bot_id, workspace_id, body)
select bot_id, workspace_id, 'PRIVATE-NOTE-ABC' from claims where label = 'two_a';
update public.bots set name = 'Private Default Name' where id = (select bot_id from claims where label = 'two_a');

create function pg_temp.begin_call(label text, step integer, model text default 'vendor/small-model')
returns jsonb language plpgsql as $$
declare c claims; result jsonb;
begin
  select * into strict c from claims where claims.label = begin_call.label;
  perform pg_temp.as_service();
  set local role service_role;
  result := public.begin_bot_model_call(c.turn_id, c.attempt_id, c.lease_id, step, model);
  reset role;
  return result;
end;
$$;
create function pg_temp.record_call(label text, step integer, input bigint, output bigint, cost numeric)
returns jsonb language plpgsql as $$
declare c claims; result jsonb;
begin
  select * into strict c from claims where claims.label = record_call.label;
  perform pg_temp.as_service();
  set local role service_role;
  result := public.record_bot_model_call(c.turn_id, c.attempt_id, c.lease_id, step, input, output, cost);
  reset role;
  return result;
end;
$$;
-- A ledger row written directly, at a given time, for window and limit fixtures.
create function pg_temp.ledger(label text, at timestamptz, cost numeric, input bigint default 10,
  output bigint default 2) returns void language sql as $$
  insert into public.bot_model_calls(bot_id, workspace_id, turn_id, attempt_id, step, model, input_tokens,
    output_tokens, cost_usd, created_at, usage_recorded_at)
  select c.bot_id, c.workspace_id, c.turn_id, gen_random_uuid(), 0, 'vendor/small-model', input, output, cost,
    at, at
  from claims c where c.label = ledger.label
$$;
create function pg_temp.calls_of(label text) returns integer language sql stable as $$
  select count(*)::integer from public.bot_model_calls call join claims c on c.turn_id = call.turn_id
  where c.label = calls_of.label
$$;

-- ===========================================================================
-- Catalog
-- ===========================================================================
select ok(bool_and(has_function_privilege('service_role', signature, 'EXECUTE')
    and not has_function_privilege('authenticated', signature, 'EXECUTE')
    and not has_function_privilege('anon', signature, 'EXECUTE')),
  'the ledger RPCs are executable by the service role only')
from unnest(array[
  'public.begin_bot_model_call(uuid,uuid,uuid,integer,text)',
  'public.record_bot_model_call(uuid,uuid,uuid,integer,bigint,bigint,numeric)'
]::regprocedure[]) signature;
select ok(bool_and(has_function_privilege('authenticated', signature, 'EXECUTE')
    and not has_function_privilege('anon', signature, 'EXECUTE')
    and not has_function_privilege('service_role', signature, 'EXECUTE')),
  'the spend RPCs for people are executable by signed-in members only')
from unnest(array[
  'public.get_my_bot_spend(uuid)',
  'public.get_workspace_bot_spend_limits(uuid)',
  'public.set_workspace_bot_spend_limits(uuid,numeric,integer,integer)',
  'public.get_workspace_bot_spend(uuid)'
]::regprocedure[]) signature;
select ok(bool_and(not has_function_privilege(role, signature, 'EXECUTE')),
  'the new internal helpers are not callable by API roles')
from unnest(array['authenticated', 'anon', 'service_role']) role
cross join unnest(array[
  'internal.bot_spend_bounds()',
  'internal.workspace_bot_spend_limits_of(uuid)',
  'internal.bot_spend_axis(numeric,bigint,bigint)',
  'internal.bot_member_spend(uuid,uuid,timestamp with time zone)',
  'internal.bot_member_spend_retry_at(uuid,uuid,timestamp with time zone,numeric,integer)',
  'internal.bot_member_spend_report(uuid,uuid,timestamp with time zone)',
  'internal.workspace_bot_spend_window(uuid,text,timestamp with time zone)',
  'internal.bot_usage_window(uuid,text,timestamp with time zone)'
]::regprocedure[]) signature;
-- Mirrored by BOT_SPEND_LIMITS in src/lib/bots/spend-contracts.ts.
select is((select to_jsonb(b) from internal.bot_spend_bounds() b),
  '{"default_daily_model_calls": 2000, "max_daily_model_calls": 100000, "min_daily_limit_usd": 0.01, "max_daily_limit_usd": 10000}'::jsonb,
  'the bounds are pinned: 2,000 calls by default, at most 100,000, and $0.01 to $10,000');
select ok(not has_table_privilege(role, 'public.bot_model_calls', privilege)
    and not has_table_privilege(role, 'public.workspace_bot_spend_limits', privilege),
  format('%s cannot %s the spend tables', role, privilege))
from unnest(array['authenticated', 'anon', 'service_role']) role
cross join unnest(array['INSERT', 'UPDATE', 'DELETE']) privilege;
select ok(has_column_privilege('authenticated', 'public.bot_model_calls', 'cost_usd', 'SELECT')
  and not has_column_privilege('authenticated', 'public.bot_model_calls', 'attempt_id', 'SELECT')
  and not has_column_privilege('authenticated', 'public.bot_model_calls', 'lease_id', 'SELECT')
  and not has_table_privilege('authenticated', 'public.workspace_bot_spend_limits', 'SELECT')
  and not has_table_privilege('anon', 'public.bot_model_calls', 'SELECT'),
  'members may read their ledger without the attempt and lease ids; limits are read through RPCs');
-- Spend failures are not retried with Try again: the same check would refuse again.
select ok(not ('bot_spend_limit_reached' = any(internal.bot_turn_retryable_error_codes()))
  and not ('bot_call_limit_reached' = any(internal.bot_turn_retryable_error_codes())),
  'the spend limit codes are not retryable');

-- ===========================================================================
-- begin_bot_model_call and record_bot_model_call: fence and idempotency
-- ===========================================================================
select is(pg_temp.begin_call('owner', 0) - 'call_id', '{"status": "allowed", "replayed": false}'::jsonb,
  'with no limits set, a call is allowed and begun');
select is((select row(step, model, input_tokens, output_tokens, cost_usd, usage_recorded_at is null)::text
  from public.bot_model_calls where turn_id = (select turn_id from claims where label = 'owner')),
  '(0,vendor/small-model,,,,t)', 'the row names the step and model, with no usage until it is recorded');
select is(pg_temp.begin_call('owner', 0)->>'call_id',
  (select id::text from public.bot_model_calls where turn_id = (select turn_id from claims where label = 'owner')),
  'beginning the same step again returns the same call');
select is(pg_temp.begin_call('owner', 0)->'replayed', 'true'::jsonb, 'and says it is a replay');
select is(pg_temp.calls_of('owner'), 1, 'a replay adds no row');
select throws_ok($$select pg_temp.begin_call('owner', 0, 'vendor/other-model')$$, 'P0005',
  'This model call was already begun for a different model.', 'the same step with another model is refused');
select throws_ok($$select pg_temp.begin_call('owner', -1)$$, '22023', null, 'a negative step is refused');
select throws_ok($$select pg_temp.begin_call('owner', 1, '')$$, '22023', null, 'an empty model is refused');
select throws_ok($$select pg_temp.begin_call('owner', 1, repeat('m', 201))$$, '22023', null,
  'a model id over 200 characters is refused');
select throws_ok($$select pg_temp.begin_call('owner', 1, E'vendor/\nmodel')$$, '22023', null,
  'a model id with a control character is refused');
select throws_ok($$select public.begin_bot_model_call(c.turn_id, c.attempt_id, gen_random_uuid(), 1, 'm')
  from claims c where c.label = 'owner'$$, 'PT409', null, 'another lease id cannot begin a call');
select throws_ok($$select public.begin_bot_model_call(c.turn_id, gen_random_uuid(), c.lease_id, 1, 'm')
  from claims c where c.label = 'owner'$$, 'PT409', null, 'another attempt id cannot begin a call');

select is(pg_temp.record_call('owner', 0, 120, 30, 0.0001234), '{"status": "recorded", "replayed": false}'::jsonb,
  'the call''s usage is recorded');
select is((select row(input_tokens, output_tokens, cost_usd, usage_recorded_at is not null)::text
  from public.bot_model_calls where turn_id = (select turn_id from claims where label = 'owner')),
  '(120,30,0.0001234,t)', 'exactly as reported');
select is(pg_temp.record_call('owner', 0, 120, 30, 0.0001234), '{"status": "recorded", "replayed": true}'::jsonb,
  'recording the same usage again is a replay');
select throws_ok($$select pg_temp.record_call('owner', 0, 121, 30, 0.0001234)$$, 'P0005', null,
  'recording different usage for a recorded call is refused');
select throws_ok($$select pg_temp.record_call('owner', 7, 1, 1, 0)$$, 'P0002',
  'No model call was begun for this step.', 'usage of a call that was never begun is refused');
select throws_ok($$select pg_temp.record_call('owner', 0, -1, 1, 0)$$, '22023', null, 'negative tokens are refused');
select throws_ok($$select pg_temp.record_call('owner', 0, 1, 1, -0.5)$$, '22023', null, 'a negative cost is refused');
select is(pg_temp.begin_call('owner', 1) ->> 'status', 'allowed', 'fixture: a second call at step 1');
select is(pg_temp.record_call('owner', 1, 50, null, null), '{"status": "recorded", "replayed": false}'::jsonb,
  'a response without output tokens or cost records them as null');
select is((select row(input_tokens, output_tokens, cost_usd)::text from public.bot_model_calls
  where turn_id = (select turn_id from claims where label = 'owner') and step = 1), '(50,,)',
  'null means not recorded, never zero');
select throws_ok($$select public.record_bot_model_call(c.turn_id, c.attempt_id, gen_random_uuid(), 1, 1, 1, 0)
  from claims c where c.label = 'owner'$$, 'PT409', null, 'another lease cannot record usage');

-- A lost lease: the rows stay, a later attempt adds its own.
select is(pg_temp.begin_call('five', 0) ->> 'status', 'allowed', 'fixture: member 5''s first attempt begins a call');
update public.bot_turns set lease_expires_at = clock_timestamp() - interval '1 second'
where id = (select turn_id from claims where label = 'five');
select throws_ok($$select pg_temp.begin_call('five', 1)$$, 'PT409', null, 'an expired lease cannot begin a call');
select pg_temp.as_service();
select ok(public.recover_expired_bot_turns(10) >= 1, 'fixture: recovery requeues the expired turn');
select is((select status::text from public.bot_turns where id = (select turn_id from claims where label = 'five')),
  'queued', 'fixture: the turn is queued again');
select is(pg_temp.calls_of('five'), 1, 'the lost attempt''s call is still in the ledger');
update claims set label = 'five_lost' where label = 'five';
set local role service_role;
insert into claims select 'five', * from public.claim_bot_turn();
reset role;
select is((select attempt_count from claims where label = 'five'), 2, 'fixture: the second attempt is claimed');
select is(pg_temp.begin_call('five', 0)->>'replayed', 'false',
  'the second attempt begins its own call at the same step');
select is(pg_temp.calls_of('five'), 2, 'both attempts'' calls count');
select is((select count(*)::integer from public.bot_model_calls call join claims c on c.turn_id = call.turn_id
  where c.label = 'five' and call.usage_recorded_at is null), 2,
  'calls whose usage never arrived stay not recorded');
select throws_ok($$select pg_temp.record_call('five', 1, 1, 1, 0.01)$$, 'P0002', null,
  'an attempt cannot record a step another attempt began');
select throws_ok($$select public.record_bot_model_call(c.turn_id, c.attempt_id, (select lease_id from claims
  where label = 'five'), 0, 1, 1, 0.01) from claims c where c.label = 'five_lost'$$, 'PT409', null,
  'the new lease cannot record the lost attempt''s call');
select is(pg_temp.record_call('five_lost', 0, 7, 3, null) ->> 'status', 'recorded',
  'the lost attempt still records the usage of the call it made, with its own ids');
select is((select row(call.input_tokens, call.output_tokens, call.cost_usd)::text from public.bot_model_calls call
  join claims c on (c.turn_id, c.attempt_id) = (call.turn_id, call.attempt_id) where c.label = 'five_lost'),
  '(7,3,)', 'fixture: its cost was not reported, so it stays not recorded');

-- A revoked owner cannot begin a call (heartbeat then cancels the turn).
update public.workspace_members set is_active = false where id = pg_temp.id(5);
select throws_ok($$select pg_temp.begin_call('five', 1)$$, '42501', null, 'a deactivated owner cannot begin a call');
select is(pg_temp.record_call('five', 0, 5, 5, 0.002) ->> 'status', 'recorded',
  'a call already made is still accounted for after the owner lost access');
update public.workspace_members set is_active = true where id = pg_temp.id(5);

-- ===========================================================================
-- Limits: reading and setting
-- ===========================================================================
select pg_temp.login(2);
set local role authenticated;
select is(public.get_workspace_bot_spend_limits(pg_temp.id(101)) - 'bounds', jsonb_build_object(
  'daily_limit_usd', null, 'daily_model_calls', 2000, 'default_daily_model_calls', 2000, 'revision', 0,
  'updated_at', null, 'can_manage', false),
  'unset by default: no dollar limit, 2,000 calls, revision 0; a member can read but not manage');
select throws_ok($$select public.set_workspace_bot_spend_limits(pg_temp.id(101), 5, 2000, 0)$$, '42501',
  'Workspace owner or admin required.', 'a member cannot set the limits');
select throws_ok($$select public.get_workspace_bot_spend_limits(pg_temp.id(102))$$, '42501', null,
  'another workspace''s limits are not readable');
reset role;

select pg_temp.login(3);
set local role authenticated;
select is(public.get_workspace_bot_spend_limits(pg_temp.id(101))->'can_manage', 'true'::jsonb,
  'an admin can manage');
select is(public.set_workspace_bot_spend_limits(pg_temp.id(101), 5.5, 1500, 0) - 'updated_at' - 'bounds',
  jsonb_build_object('daily_limit_usd', 5.5, 'daily_model_calls', 1500, 'default_daily_model_calls', 2000,
    'revision', 1, 'can_manage', true), 'an admin sets a limit: revision 1');
reset role;
select is((select updated_by_member_id from public.workspace_bot_spend_limits where workspace_id = pg_temp.id(101)),
  pg_temp.id(3), 'the row names who saved it');
set local role authenticated;
select throws_ok($$select public.set_workspace_bot_spend_limits(pg_temp.id(101), 6, 1500, 0)$$, 'PT409',
  'The limits changed since they were read. Reload before saving.', 'a save naming an older revision is refused');
select is(public.set_workspace_bot_spend_limits(pg_temp.id(101), 5.50, 1500, 0)->'revision', '1'::jsonb,
  'saving the values in force again succeeds without a new revision');
select throws_ok($$select public.set_workspace_bot_spend_limits(pg_temp.id(101), 0, 1500, 1)$$, '22023', null,
  'a zero dollar limit is refused');
select throws_ok($$select public.set_workspace_bot_spend_limits(pg_temp.id(101), 0.001, 1500, 1)$$, '22023', null,
  'a fraction of a cent is refused');
select throws_ok($$select public.set_workspace_bot_spend_limits(pg_temp.id(101), 10000.01, 1500, 1)$$, '22023', null,
  'more than $10,000 is refused');
select throws_ok($$select public.set_workspace_bot_spend_limits(pg_temp.id(101), 5, 0, 1)$$, '22023', null,
  'a zero call limit is refused');
select throws_ok($$select public.set_workspace_bot_spend_limits(pg_temp.id(101), 5, 100001, 1)$$, '22023', null,
  'more than 100,000 calls is refused');
select throws_ok($$select public.set_workspace_bot_spend_limits(pg_temp.id(101), 5, null, 1)$$, '22023', null,
  'the call limit cannot be unset');
select throws_ok($$select public.set_workspace_bot_spend_limits(pg_temp.id(101), 5, 1500, null)$$, '22023', null,
  'a missing revision is refused');
select is(public.set_workspace_bot_spend_limits(pg_temp.id(101), 10000, 100000, 1)->'revision', '2'::jsonb,
  'the upper bounds are accepted');
select is(public.set_workspace_bot_spend_limits(pg_temp.id(101), null, 2000, 2)->'daily_limit_usd', 'null'::jsonb,
  'null removes the dollar limit');
select throws_ok($$select public.set_workspace_bot_spend_limits(pg_temp.id(102), 5, 2000, 0)$$, '42501', null,
  'an admin of one workspace cannot set another''s limits');
reset role;

update public.workspaces set deletion_requested_at = now() where id = pg_temp.id(101);
select pg_temp.login(1);
set local role authenticated;
select throws_ok($$select public.set_workspace_bot_spend_limits(pg_temp.id(101), 1, 2000, 3)$$, 'P0010', null,
  'limits cannot change in a deleting workspace');
reset role;
update public.workspaces set deletion_requested_at = null where id = pg_temp.id(101);
update public.workspace_members set is_active = false where id = pg_temp.id(3);
select pg_temp.login(3);
set local role authenticated;
select throws_ok($$select public.set_workspace_bot_spend_limits(pg_temp.id(101), 1, 2000, 3)$$, '42501', null,
  'a deactivated admin cannot set the limits');
reset role;
update public.workspace_members set is_active = true where id = pg_temp.id(3);
select set_config('request.jwt.claim.sub', '', true);
set local role authenticated;
select throws_ok($$select public.get_workspace_bot_spend_limits(pg_temp.id(101))$$, '42501', null,
  'no user, no limits');
reset role;

-- ===========================================================================
-- Enforcement
-- ===========================================================================
-- Member 2: two bots. Ledger rows 24 h + 1 s ago (outside), exactly 24 h ago
-- (inside), 23 h ago and 1 h ago on the second bot, and one without a cost.
select pg_temp.ledger('two_a', now() - interval '24 hours 1 second', 1.00);
select pg_temp.ledger('two_a', now() - interval '24 hours', 0.02);
select pg_temp.ledger('two_b', now() - interval '23 hours', 0.01);
select pg_temp.ledger('two_b', now() - interval '1 hour', 0.01);
select pg_temp.ledger('two_a', now() - interval '30 minutes', null, null, null);

select pg_temp.login(2);
set local role authenticated;
create temp table spend_unset as select public.get_my_bot_spend((select bot_id from claims where label = 'two_a')) as s;
reset role;
select is((select s - 'as_of' - 'since' from spend_unset), jsonb_build_object(
  'limits', jsonb_build_object('daily_limit_usd', null, 'daily_model_calls', 2000, 'default_daily_model_calls', 2000),
  'bots', 2, 'model_calls', 4,
  'input_tokens', jsonb_build_object('sum', 30, 'recorded_calls', 3, 'not_recorded_calls', 1),
  'output_tokens', jsonb_build_object('sum', 6, 'recorded_calls', 3, 'not_recorded_calls', 1),
  'cost_usd', jsonb_build_object('sum', 0.04, 'recorded_calls', 3, 'not_recorded_calls', 1),
  'spend_limit_reached', false, 'call_limit_reached', false, 'spend_retry_at', null, 'calls_retry_at', null),
  'a member''s spend sums both bots, counts a call exactly 24 hours old and not one a second older');
select ok((select (s->>'as_of')::timestamptz = now() and (s->>'since')::timestamptz = now() - interval '24 hours'
  from spend_unset), 'the window is the last 24 hours by the database clock');
select is(pg_temp.begin_call('two_a', 0) ->> 'status', 'allowed', 'with no dollar limit, spend is not checked');

-- A $0.05 limit: 0.04 spent, so the next call is allowed; then it costs 0.01.
select pg_temp.login(1);
set local role authenticated;
select is(public.set_workspace_bot_spend_limits(pg_temp.id(101), 0.05, 2000, 3)->'revision', '4'::jsonb,
  'fixture: the owner sets $0.05 per member per day');
reset role;
select is(pg_temp.begin_call('two_b', 0) ->> 'status', 'allowed', 'under the limit, a call is allowed');
select is(pg_temp.record_call('two_b', 0, 10, 2, 0.01) ->> 'status', 'recorded', 'fixture: it cost $0.01');
create temp table refused as select pg_temp.begin_call('two_a', 1) as r;
select is((select r->>'status' from refused), 'refused', 'at the limit, the next call is refused');
select is((select r->>'code' from refused), 'bot_spend_limit_reached', 'with the spend code');
select is((select (r->>'retry_at')::timestamptz from refused), now(),
  'it can call again once the call from exactly 24 hours ago ages out, which brings it under $0.05');
select is((select r->'spend'->'cost_usd' from refused),
  jsonb_build_object('sum', 0.05, 'recorded_calls', 4, 'not_recorded_calls', 2),
  'the refusal reports what was spent, across both bots');
select is(pg_temp.calls_of('two_a'), 4, 'a refusal writes nothing');
select is((select r->'spend'->'limits'->'daily_limit_usd' from refused), '0.05'::jsonb, 'and the limit');
-- The same step that was already begun is a replay, never re-checked.
select is(pg_temp.begin_call('two_a', 0) ->> 'status', 'allowed', 'a replay of a begun call is not refused');
-- Other members and workspaces are unaffected.
select is(pg_temp.begin_call('owner', 2) ->> 'status', 'allowed', 'another member of the workspace may still call');
select is(pg_temp.begin_call('foreign', 0) ->> 'status', 'allowed', 'a member of another workspace may still call');

-- Calls without a cost never count toward the dollar limit.
select pg_temp.login(1);
set local role authenticated;
select is(public.set_workspace_bot_spend_limits(pg_temp.id(101), 0.10, 2000, 4)->'revision', '5'::jsonb,
  'fixture: the owner raises the limit to $0.10');
reset role;
select is(pg_temp.begin_call('two_a', 1) ->> 'status', 'allowed', 'raising the limit lets the next call through');
select pg_temp.ledger('two_a', now() - interval '10 minutes', null, 1000000, 1000000);
select pg_temp.ledger('two_a', now() - interval '9 minutes', null, 1000000, 1000000);
select is(pg_temp.begin_call('two_a', 2) ->> 'status', 'allowed', 'calls whose cost was not recorded do not count toward dollars');

-- The call cap: always on, counts every call, cost or not.
select is((select count(*)::integer from public.bot_model_calls call join public.bots bot on bot.id = call.bot_id
  where bot.owner_member_id = pg_temp.id(2) and call.created_at >= now() - interval '24 hours'), 10,
  'fixture: member 2 has 10 calls in the window');
select pg_temp.login(3);
set local role authenticated;
select is(public.set_workspace_bot_spend_limits(pg_temp.id(101), null, 10, 5)->'daily_model_calls', '10'::jsonb,
  'fixture: an admin caps calls at 10 and removes the dollar limit');
reset role;
create temp table capped as select pg_temp.begin_call('two_b', 1) as r;
select is((select r->>'code' from capped), 'bot_call_limit_reached', 'at the cap, the next call is refused');
select is((select (r->>'retry_at')::timestamptz from capped), now(),
  'it can call again when the oldest call in the window ages out');
select is((select r->'spend'->'model_calls' from capped), '10'::jsonb, 'the refusal counts the calls');
select is(pg_temp.begin_call('owner', 3) ->> 'status', 'allowed', 'the cap is per member');

-- Both limits reached: the code is the one that clears later.
select pg_temp.login(1);
set local role authenticated;
select is(public.set_workspace_bot_spend_limits(pg_temp.id(101), 0.03, 10, 6)->'revision', '7'::jsonb,
  'fixture: both a $0.03 limit and a 10-call cap');
reset role;
-- With the $0.02 call moved to 2 hours ago: spend is 0.01 (-23h) + 0.02 (-2h) + 0.01
-- (-1h) + 0.01 (now) = 0.05, which falls under $0.03 once the -2h call ages out.
-- Calls: 10 with a cap of 10 clear when the oldest (-23h) ages out, earlier.
update public.bot_model_calls set created_at = now() - interval '2 hours'
where cost_usd = 0.02 and bot_id = (select bot_id from claims where label = 'two_a');
create temp table both_reached as select pg_temp.begin_call('two_b', 1) as r;
select is((select r->>'code' from both_reached), 'bot_spend_limit_reached',
  'when both are reached, the later one is reported');
select is((select (r->>'retry_at')::timestamptz from both_reached), now() + interval '22 hours',
  'retry_at is when spend clears: once the -2h call ages out');
select is((select (r->'spend'->>'calls_retry_at')::timestamptz from both_reached), now() + interval '1 hour',
  'the call cap would clear earlier, when the -23h call ages out');

-- ===========================================================================
-- get_my_bot_spend and get_bot_usage
-- ===========================================================================
select pg_temp.login(1);
set local role authenticated;
select throws_ok($$select public.get_my_bot_spend((select bot_id from claims where label = 'two_a'))$$, '42501',
  'Bot is unavailable.', 'a workspace owner cannot read a member''s own spend');
select is(public.get_my_bot_spend((select bot_id from claims where label = 'owner'))->'model_calls', '4'::jsonb,
  'the owner reads their own');
reset role;
select pg_temp.login(2);
set local role authenticated;
select is((select count(*)::integer from public.bot_model_calls), 11,
  'a member reads the ledger of their own bots, and only theirs');
select is((public.get_bot_usage((select bot_id from claims where label = 'two_b'))->'windows'->0) - 'since',
  jsonb_build_object(
    'window', '24h',
    'turns', jsonb_build_object('finished', 0, 'succeeded', 0, 'failed', 0, 'canceled', 0),
    'model_calls', 3,
    'input_tokens', jsonb_build_object('sum', 30, 'recorded_calls', 3, 'not_recorded_calls', 0),
    'output_tokens', jsonb_build_object('sum', 6, 'recorded_calls', 3, 'not_recorded_calls', 0),
    'cost_usd', jsonb_build_object('sum', 0.03, 'recorded_calls', 3, 'not_recorded_calls', 0)),
  'get_bot_usage reports one bot''s calls from the ledger, before any turn finished');
reset role;
select pg_temp.login(5);
set local role authenticated;
select is(public.get_bot_usage((select bot_id from claims where label = 'five'))->'windows'->0->'cost_usd',
  jsonb_build_object('sum', 0.002, 'recorded_calls', 1, 'not_recorded_calls', 1),
  'the usage report includes the attempt that lost its lease, as not recorded');
reset role;

-- ===========================================================================
-- get_workspace_bot_spend: owners and admins, amounts only
-- ===========================================================================
select pg_temp.login(2);
set local role authenticated;
select throws_ok($$select public.get_workspace_bot_spend(pg_temp.id(101))$$, '42501',
  'Workspace owner or admin required.', 'a member gets nothing');
reset role;
select pg_temp.login(4);
set local role authenticated;
select throws_ok($$select public.get_workspace_bot_spend(pg_temp.id(101))$$, '42501', null,
  'the owner of another workspace gets nothing');
reset role;
select set_config('request.jwt.claim.sub', '', true);
set local role authenticated;
select throws_ok($$select public.get_workspace_bot_spend(pg_temp.id(101))$$, '42501', null, 'no user, nothing');
reset role;

select pg_temp.login(3);
set local role authenticated;
create temp table workspace_view as select public.get_workspace_bot_spend(pg_temp.id(101)) as v;
reset role;
select is((select jsonb_agg(w->'window') from workspace_view, jsonb_array_elements(v->'windows') w),
  '["24h", "7d", "30d"]'::jsonb, 'the view has the 24-hour, 7-day and 30-day windows');
select is((select v->'windows'->0->'totals' from workspace_view), jsonb_build_object(
  'members', 3, 'bots', 4, 'model_calls', 16,
  'input_tokens', jsonb_build_object('sum', 2000222, 'recorded_calls', 10, 'not_recorded_calls', 6),
  'output_tokens', jsonb_build_object('sum', 2000046, 'recorded_calls', 9, 'not_recorded_calls', 7),
  'cost_usd', jsonb_build_object('sum', 0.0521234, 'recorded_calls', 6, 'not_recorded_calls', 10)),
  'totals over the last 24 hours, with what was not recorded');
select is((select jsonb_agg(m.value - 'member_id' order by m.ordinality) from workspace_view,
    jsonb_array_elements(v->'windows'->0->'members') with ordinality as m(value, ordinality)),
  jsonb_build_array(
    jsonb_build_object('name', 'member-two', 'active', true, 'bots', 2, 'model_calls', 10,
      'input_tokens', jsonb_build_object('sum', 2000040, 'recorded_calls', 6, 'not_recorded_calls', 4),
      'output_tokens', jsonb_build_object('sum', 2000008, 'recorded_calls', 6, 'not_recorded_calls', 4),
      'cost_usd', jsonb_build_object('sum', 0.05, 'recorded_calls', 4, 'not_recorded_calls', 6)),
    jsonb_build_object('name', 'Member Five', 'active', true, 'bots', 1, 'model_calls', 2,
      'input_tokens', jsonb_build_object('sum', 12, 'recorded_calls', 2, 'not_recorded_calls', 0),
      'output_tokens', jsonb_build_object('sum', 8, 'recorded_calls', 2, 'not_recorded_calls', 0),
      'cost_usd', jsonb_build_object('sum', 0.002, 'recorded_calls', 1, 'not_recorded_calls', 1)),
    jsonb_build_object('name', 'Owner One', 'active', true, 'bots', 1, 'model_calls', 4,
      'input_tokens', jsonb_build_object('sum', 170, 'recorded_calls', 2, 'not_recorded_calls', 2),
      'output_tokens', jsonb_build_object('sum', 30, 'recorded_calls', 1, 'not_recorded_calls', 3),
      'cost_usd', jsonb_build_object('sum', 0.0001234, 'recorded_calls', 1, 'not_recorded_calls', 3))),
  'per member: name (username when the full name is blank), bot count, calls, tokens and cost, by cost');
select is((select array_agg(distinct key order by key) from workspace_view,
    jsonb_array_elements(v->'windows') w, jsonb_array_elements(w->'members') m, jsonb_object_keys(m) key),
  array['active', 'bots', 'cost_usd', 'input_tokens', 'member_id', 'model_calls', 'name', 'output_tokens'],
  'a member entry has amounts and the member''s identity, nothing else');
select is((select array_agg(distinct key order by key) from workspace_view, jsonb_object_keys(v) key),
  array['as_of', 'windows'], 'the view has no other top-level fields');
select ok((select v::text !~ '(PRIVATE-|Secret Project Bot|Private Default Name|vendor/small-model)' from workspace_view),
  'no bot name, instructions, note, message or model appears anywhere in the view');
select ok((select not exists (select 1 from public.bots bot where position(bot.id::text in v::text) > 0)
    and not exists (select 1 from public.bot_turns turn where position(turn.id::text in v::text) > 0)
  from workspace_view), 'no bot or turn id appears in the view');
select is((select v->'windows'->2->'totals'->'model_calls' from workspace_view), '17'::jsonb,
  'the 30-day window also counts the call from more than 24 hours ago');
select ok((select v::text !~ 'Owner Four' from workspace_view), 'another workspace''s members never appear');
select is((select jsonb_array_length(v->'windows'->0->'members') from workspace_view), 3,
  'members without calls are not listed');
reset role;

select pg_temp.login(4);
set local role authenticated;
select is(public.get_workspace_bot_spend(pg_temp.id(102))->'windows'->0->'totals'->'model_calls', '1'::jsonb,
  'the owner of W2 sees only W2''s calls');
reset role;
-- An empty workspace: totals with null sums, never zero.
delete from public.bot_model_calls where workspace_id = pg_temp.id(102);
select pg_temp.login(4);
set local role authenticated;
select is(public.get_workspace_bot_spend(pg_temp.id(102))->'windows'->0, jsonb_build_object(
  'window', '24h', 'since', now() - interval '24 hours',
  'totals', jsonb_build_object('members', 0, 'bots', 0, 'model_calls', 0,
    'input_tokens', jsonb_build_object('sum', null, 'recorded_calls', 0, 'not_recorded_calls', 0),
    'output_tokens', jsonb_build_object('sum', null, 'recorded_calls', 0, 'not_recorded_calls', 0),
    'cost_usd', jsonb_build_object('sum', null, 'recorded_calls', 0, 'not_recorded_calls', 0)),
  'members', '[]'::jsonb, 'members_has_more', false), 'an empty workspace has null sums and no members');
reset role;

select * from finish();
rollback;
