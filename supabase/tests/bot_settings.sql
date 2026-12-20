-- Bot settings (migration 20261220204100_bot_settings, docs/architecture/bots.md):
-- the owner's instructions (owner only, bounds, normalization, the expected
-- revision, archived bots and deleting workspaces), the owner's usage (owner
-- only, windows, unrecorded usage, counts per outcome), and Try again on a
-- failed turn (each refusal, idempotency, one active turn, the card gate
-- following the retry link, the newest failed turn only, not after a later
-- member message, eligibility per failure code, non-owners).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('b0750000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
-- Signs in as fixture user n. Run `set local role authenticated` after it.
create function pg_temp.login(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claim.sub', pg_temp.id(n)::text, true);
$$;
create function pg_temp.as_service() returns void language sql as $$
  select set_config('request.jwt.claim.role', 'service_role', true),
    set_config('request.jwt.claim.sub', '', true);
$$;

-- Users 1-4. W1 (101): 1 owner, 2 member, 3 member (deactivated later).
-- W2 (102): 4 owner (its workspace is deleted later).
insert into auth.users(id, email)
select pg_temp.id(n), 'bot-settings-' || n || '@example.test' from generate_series(1, 4) n;
insert into public.workspaces(id, slug, name) values
  (pg_temp.id(101), 'bot-settings-one', 'Bot settings one'),
  (pg_temp.id(102), 'bot-settings-two', 'Bot settings two');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active) values
  (pg_temp.id(1), pg_temp.id(101), pg_temp.id(1), 'human', 'owner', true),
  (pg_temp.id(2), pg_temp.id(101), pg_temp.id(2), 'human', 'member', true),
  (pg_temp.id(3), pg_temp.id(101), pg_temp.id(3), 'human', 'member', true),
  (pg_temp.id(4), pg_temp.id(102), pg_temp.id(4), 'human', 'owner', true);

create temp table bot_ids(member_id uuid primary key, bot_id uuid not null);
grant select on bot_ids to authenticated, service_role;
create function pg_temp.bot_of(member_n integer) returns uuid language sql stable as $$
  select bot_id from bot_ids where member_id = pg_temp.id(member_n)
$$;
do $$
begin
  for n in 1..4 loop
    perform pg_temp.login(n);
    insert into bot_ids select pg_temp.id(n), (public.ensure_my_bot(pg_temp.id(case when n = 4 then 102 else 101 end))).id;
  end loop;
end $$;

-- ===========================================================================
-- Catalog
-- ===========================================================================
select ok(bool_and(has_function_privilege('authenticated', signature, 'EXECUTE')
    and not has_function_privilege('anon', signature, 'EXECUTE')
    and not has_function_privilege('service_role', signature, 'EXECUTE')),
  'the three settings RPCs are executable by signed-in members only')
from unnest(array[
  'public.set_bot_instructions(uuid,text,integer)',
  'public.get_bot_usage(uuid)',
  'public.retry_bot_turn(uuid,uuid,uuid)'
]::regprocedure[]) signature;
select ok(bool_and(not has_function_privilege(role, signature, 'EXECUTE')),
  'the new internal helpers are not callable by API roles')
from unnest(array['authenticated', 'anon', 'service_role']) role
cross join unnest(array[
  'internal.bot_turn_member_message_sequence(uuid)',
  'internal.bot_turn_has_member_message(uuid)',
  'internal.bot_turn_retryable_error_codes()',
  'internal.bot_usage_window(uuid,text,timestamp with time zone)'
]::regprocedure[]) signature;
select ok(has_column_privilege('authenticated', 'public.bot_turns', 'retry_of_turn_id', 'SELECT')
  and not has_column_privilege('authenticated', 'public.bot_turns', 'retry_request_id', 'SELECT')
  and has_column_privilege('authenticated', 'public.bots', 'instructions_revision', 'SELECT'),
  'members see which turn a retry answers and the instructions revision, not the retry request id');
-- Mirrored by BOT_TURN_RETRYABLE_ERROR_CODES in src/lib/bots/contracts.ts.
select is(internal.bot_turn_retryable_error_codes(),
  array['provider_unavailable', 'provider_invalid_response', 'turn_timeout', 'max_steps_exhausted',
    'message_conflict', 'internal_error', 'lease_expired']::text[],
  'the retryable failure codes are pinned');
select is((select instructions_revision from public.bots where id = pg_temp.bot_of(1)), 0,
  'a new bot starts at instructions revision 0');

-- ===========================================================================
-- set_bot_instructions
-- ===========================================================================
select pg_temp.login(1);
set local role authenticated;
select is(public.set_bot_instructions(pg_temp.bot_of(1), E'  Be brief.\r\nUse lists.\r\n\n', 0),
  jsonb_build_object('instructions_md', E'Be brief.\nUse lists.', 'instructions_revision', 1),
  'the owner saves trimmed instructions with \n line endings and gets revision 1');
select is((select instructions_md from public.bots where id = pg_temp.bot_of(1)), E'Be brief.\nUse lists.',
  'the instructions are stored');
select is(public.set_bot_instructions(pg_temp.bot_of(1), E'Be brief.\nUse lists.', 0),
  jsonb_build_object('instructions_md', E'Be brief.\nUse lists.', 'instructions_revision', 1),
  'saving the stored text again is a no-op that succeeds whatever revision it names');
select throws_ok($$select public.set_bot_instructions(pg_temp.bot_of(1), 'Something else', 0)$$, 'PT409',
  'The instructions changed since they were read. Reload before saving.',
  'a save naming an older revision is refused instead of overwriting');
select is(public.set_bot_instructions(pg_temp.bot_of(1), E'Tabs\tand\nnewlines are fine', 1)->'instructions_revision',
  '2'::jsonb, 'a save naming the current revision bumps it');
select throws_ok($$select public.set_bot_instructions(pg_temp.bot_of(1), E'bell\u0007', 2)$$, '22023',
  'Instructions cannot contain control characters other than newline and tab.', 'control characters are refused');
select throws_ok($$select public.set_bot_instructions(pg_temp.bot_of(1), E'nul-free\u001b[31m', 2)$$, '22023',
  null, 'an escape sequence is refused');
select throws_ok($$select public.set_bot_instructions(pg_temp.bot_of(1), E'c1\u0085', 2)$$, '22023',
  null, 'a C1 control character is refused');
select is(public.set_bot_instructions(pg_temp.bot_of(1), repeat('é', 20000), 2)->'instructions_revision', '3'::jsonb,
  '20,000 characters (not bytes) are accepted');
select throws_ok($$select public.set_bot_instructions(pg_temp.bot_of(1), repeat('a', 20001), 3)$$, '22023',
  'Instructions can be at most 20000 characters.', '20,001 characters are refused by the column''s own limit');
select is(public.set_bot_instructions(pg_temp.bot_of(1), repeat('a', 20000) || E'\n\n ', 3)->'instructions_revision',
  '4'::jsonb, 'the limit applies after trimming');
select is(public.set_bot_instructions(pg_temp.bot_of(1), E' \n\t', 4),
  jsonb_build_object('instructions_md', '', 'instructions_revision', 5), 'blank text clears the instructions');
select throws_ok($$select public.set_bot_instructions(pg_temp.bot_of(1), null, 5)$$, '22023', null, 'null text is refused');
select throws_ok($$select public.set_bot_instructions(pg_temp.bot_of(1), 'x', null)$$, '22023', null,
  'a missing revision is refused');
select throws_ok($$select public.set_bot_instructions(pg_temp.bot_of(1), 'x', -1)$$, '22023', null,
  'a negative revision is refused');
select throws_ok($$select public.set_bot_instructions(pg_temp.bot_of(2), 'Mine now', 0)$$, '42501',
  'Bot is unavailable.', 'another member cannot set the owner''s instructions');
select throws_ok($$select public.set_bot_instructions('b0750000-0000-4000-8000-000000009999', 'x', 0)$$, '42501',
  'Bot is unavailable.', 'a missing bot reads as unavailable');
reset role;
select set_config('request.jwt.claim.sub', '', true);
set local role authenticated;
select throws_ok($$select public.set_bot_instructions(pg_temp.bot_of(1), 'x', 5)$$, '42501', null,
  'a caller without a user id is refused');
reset role;

-- A workspace owner has no access to a member's bot.
select pg_temp.login(1);
set local role authenticated;
select throws_ok($$select public.set_bot_instructions(pg_temp.bot_of(3), 'x', 0)$$, '42501', null,
  'a workspace owner cannot set a member''s instructions');
reset role;

update public.bots set status = 'archived' where id = pg_temp.bot_of(1);
select pg_temp.login(1);
set local role authenticated;
select throws_ok($$select public.set_bot_instructions(pg_temp.bot_of(1), 'x', 5)$$, 'P0003', 'Bot is archived.',
  'an archived bot''s instructions cannot change');
reset role;
update public.bots set status = 'active' where id = pg_temp.bot_of(1);

update public.workspaces set deletion_requested_at = now() where id = pg_temp.id(102);
select pg_temp.login(4);
set local role authenticated;
select throws_ok($$select public.set_bot_instructions(pg_temp.bot_of(4), 'x', 0)$$, 'P0010', null,
  'instructions cannot change in a workspace being deleted');
select lives_ok($$select public.get_bot_usage(pg_temp.bot_of(4))$$, 'usage stays readable in a deleting workspace');
reset role;
update public.workspaces set deletion_requested_at = null where id = pg_temp.id(102);

update public.workspace_members set is_active = false where id = pg_temp.id(3);
select pg_temp.login(3);
set local role authenticated;
select throws_ok($$select public.set_bot_instructions(pg_temp.bot_of(3), 'x', 0)$$, '42501', null,
  'a deactivated owner cannot set instructions');
select throws_ok($$select public.get_bot_usage(pg_temp.bot_of(3))$$, '42501', null,
  'a deactivated owner cannot read usage');
reset role;

-- The prompt reads what was saved.
select pg_temp.login(1);
set local role authenticated;
select lives_ok($$select public.set_bot_instructions(pg_temp.bot_of(1), 'Answer in one short sentence.', 5)$$,
  'fixture: instructions for the turn context');
reset role;

-- ===========================================================================
-- get_bot_usage
-- ===========================================================================
-- Bot 2: turns finished 1 h, 2 h, 3 h, 2 d, 5 d, 10 d and 40 d ago, and one queued.
insert into public.bot_turns(id, bot_id, workspace_id, wake_reason, status, attempt_count, started_at, finished_at,
  input_tokens, output_tokens, cost_usd, error_code, error_detail) values
  (pg_temp.id(601), pg_temp.bot_of(2), pg_temp.id(101), 'user_message', 'succeeded', 1, now() - interval '61 minutes',
    now() - interval '1 hour', 10, 5, 0.0000001, null, null),
  (pg_temp.id(602), pg_temp.bot_of(2), pg_temp.id(101), 'user_message', 'succeeded', 1, now() - interval '121 minutes',
    now() - interval '2 hours', 20, 7, 0.0007103, null, null),
  (pg_temp.id(603), pg_temp.bot_of(2), pg_temp.id(101), 'user_message', 'failed', 3, now() - interval '200 minutes',
    now() - interval '3 hours', null, null, null, 'lease_expired', 'Stopped responding.'),
  (pg_temp.id(604), pg_temp.bot_of(2), pg_temp.id(101), 'user_message', 'failed', 1, now() - interval '2 days',
    now() - interval '2 days', 0, 0, 0, 'openrouter_key_missing', 'No key.'),
  (pg_temp.id(605), pg_temp.bot_of(2), pg_temp.id(101), 'user_message', 'canceled', 1, now() - interval '5 days',
    now() - interval '5 days', null, null, null, 'superseded', 'Superseded.'),
  (pg_temp.id(606), pg_temp.bot_of(2), pg_temp.id(101), 'user_message', 'succeeded', 1, now() - interval '10 days',
    now() - interval '10 days', 100, null, 0.01, null, null),
  (pg_temp.id(607), pg_temp.bot_of(2), pg_temp.id(101), 'user_message', 'succeeded', 1, now() - interval '40 days',
    now() - interval '40 days', 1000, 1000, 1, null, null);
insert into public.bot_turns(id, bot_id, workspace_id, wake_reason) values
  (pg_temp.id(608), pg_temp.bot_of(2), pg_temp.id(101), 'user_message');
insert into public.bot_messages(bot_id, workspace_id, sequence, request_id, author, kind, body_md, payload, turn_id)
values
  (pg_temp.bot_of(2), pg_temp.id(101), 1, pg_temp.id(701), 'bot', 'message', 'Old', '{"final": true, "model": "old/model"}',
    pg_temp.id(606)),
  (pg_temp.bot_of(2), pg_temp.id(101), 2, pg_temp.id(702), 'bot', 'message', 'New', '{"final": true, "model": "vendor/small-model"}',
    pg_temp.id(602)),
  (pg_temp.bot_of(2), pg_temp.id(101), 3, pg_temp.id(703), 'system', 'notice', 'Failed', '{"final": true, "code": "bot_turn_failed"}',
    pg_temp.id(603));
update public.bots set last_message_sequence = 3 where id = pg_temp.bot_of(2);
-- Since 20261220204400_bot_spend, tokens and cost come from the model-call
-- ledger, one row per call: 601 made one call, 602 two, 603 two whose answers
-- never arrived, 604 one refused before inference (recorded zeros), 605 one
-- that was lost, 606 one without output tokens, 607 one 40 days ago.
insert into public.bot_model_calls(bot_id, workspace_id, turn_id, attempt_id, lease_id, step, model,
  input_tokens, output_tokens, cost_usd, created_at, usage_recorded_at)
select pg_temp.bot_of(2), pg_temp.id(101), pg_temp.id(turn), gen_random_uuid(), gen_random_uuid(), step,
  'vendor/small-model',
  input, output, cost, now() - age, case when input is null and output is null and cost is null then null
    else now() - age end
from (values
  (601, 0, 10, 5, 0.0000001, interval '61 minutes'),
  (602, 0, 12, 4, 0.0007, interval '122 minutes'),
  (602, 1, 8, 3, 0.0000103, interval '121 minutes'),
  (603, 0, null, null, null, interval '200 minutes'),
  (603, 1, null, null, null, interval '199 minutes'),
  (604, 0, 0, 0, 0, interval '2 days'),
  (605, 0, null, null, null, interval '5 days'),
  (606, 0, 100, null, 0.01, interval '10 days'),
  (607, 0, 1000, 1000, 1, interval '40 days')
) as call(turn, step, input, output, cost, age);

select pg_temp.login(2);
set local role authenticated;
create temp table usage_result as select public.get_bot_usage(pg_temp.bot_of(2)) as usage;
reset role;
select is((select jsonb_agg(w->'window') from usage_result, jsonb_array_elements(usage->'windows') w),
  '["24h", "7d", "30d"]'::jsonb, 'usage has the 24-hour, 7-day and 30-day windows');
select is((select (usage->'windows'->0) - 'since' from usage_result), jsonb_build_object(
  'window', '24h',
  'turns', jsonb_build_object('finished', 3, 'succeeded', 2, 'failed', 1, 'canceled', 0),
  'model_calls', 5,
  'input_tokens', jsonb_build_object('sum', 30, 'recorded_calls', 3, 'not_recorded_calls', 2),
  'output_tokens', jsonb_build_object('sum', 12, 'recorded_calls', 3, 'not_recorded_calls', 2),
  'cost_usd', jsonb_build_object('sum', 0.0007104, 'recorded_calls', 3, 'not_recorded_calls', 2)),
  'the last 24 hours: turns by outcome, exact sums over calls, and the calls that recorded nothing counted separately');
select is((select (usage->'windows'->1) - 'since' from usage_result), jsonb_build_object(
  'window', '7d',
  'turns', jsonb_build_object('finished', 5, 'succeeded', 2, 'failed', 2, 'canceled', 1),
  'model_calls', 7,
  'input_tokens', jsonb_build_object('sum', 30, 'recorded_calls', 4, 'not_recorded_calls', 3),
  'output_tokens', jsonb_build_object('sum', 12, 'recorded_calls', 4, 'not_recorded_calls', 3),
  'cost_usd', jsonb_build_object('sum', 0.0007104, 'recorded_calls', 4, 'not_recorded_calls', 3)),
  'the last 7 days: a recorded zero counts as recorded, the canceled turn''s lost call as not recorded');
select is((select (usage->'windows'->2) - 'since' from usage_result), jsonb_build_object(
  'window', '30d',
  'turns', jsonb_build_object('finished', 6, 'succeeded', 3, 'failed', 2, 'canceled', 1),
  'model_calls', 8,
  'input_tokens', jsonb_build_object('sum', 130, 'recorded_calls', 5, 'not_recorded_calls', 3),
  'output_tokens', jsonb_build_object('sum', 12, 'recorded_calls', 4, 'not_recorded_calls', 4),
  'cost_usd', jsonb_build_object('sum', 0.0107104, 'recorded_calls', 5, 'not_recorded_calls', 3)),
  'the last 30 days: axes are counted independently and older calls are left out');
select ok((select (usage->>'as_of')::timestamptz = now()
    and ((usage->'windows'->0->>'since')::timestamptz) = now() - interval '24 hours'
    and ((usage->'windows'->2->>'since')::timestamptz) = now() - interval '30 days' from usage_result),
  'windows are measured by the database clock');
select is((select usage->'active_turns' from usage_result), '1'::jsonb, 'queued and running turns are counted apart');
select is((select usage->'latest_answer'->>'model' from usage_result), 'vendor/small-model',
  'the model of the newest answer is reported');

-- Bot 1 has no finished turns: sums are null, never zero.
select pg_temp.login(1);
set local role authenticated;
select is(public.get_bot_usage(pg_temp.bot_of(1))->'windows'->0->'cost_usd',
  jsonb_build_object('sum', null, 'recorded_calls', 0, 'not_recorded_calls', 0),
  'with no model calls the sum is null, not zero');
select is(public.get_bot_usage(pg_temp.bot_of(1))->'latest_answer', 'null'::jsonb, 'no answer yet');
select throws_ok($$select public.get_bot_usage(pg_temp.bot_of(2))$$, '42501', 'Bot is unavailable.',
  'a workspace owner cannot read a member''s usage');
reset role;
select set_config('request.jwt.claim.sub', '', true);
set local role authenticated;
select throws_ok($$select public.get_bot_usage(pg_temp.bot_of(2))$$, '42501', null, 'no user, no usage');
reset role;
update public.bots set status = 'archived' where id = pg_temp.bot_of(2);
select pg_temp.login(2);
set local role authenticated;
select lives_ok($$select public.get_bot_usage(pg_temp.bot_of(2))$$, 'an archived bot''s usage stays readable');
reset role;
update public.bots set status = 'active' where id = pg_temp.bot_of(2);
-- Bot 2's queued turn would be claimed below; finish it.
update public.bot_turns set status = 'canceled', finished_at = now(), error_code = 'superseded'
where id = pg_temp.id(608);

-- ===========================================================================
-- retry_bot_turn
-- ===========================================================================
-- Turns of bot 1. Claims run as the service role; only bot 1 has queued turns.
create temp table claims(label text primary key, turn_id uuid, bot_id uuid, workspace_id uuid, owner_member_id uuid,
  wake_reason public.bot_turn_wake_reason, attempt_count integer, attempt_id uuid, lease_id uuid,
  lease_expires_at timestamptz, deadline_at timestamptz);
grant all on claims to service_role, authenticated;
create temp table posted(label text primary key, message public.bot_messages);
grant all on posted to authenticated, service_role;
create temp table retried(label text primary key, result jsonb);
grant all on retried to authenticated, service_role;

create function pg_temp.post(label text, body text) returns void language plpgsql as $$
begin
  perform pg_temp.login(1);
  insert into posted select label, public.post_bot_message(pg_temp.bot_of(1), body, gen_random_uuid());
end $$;
create function pg_temp.claim(label text) returns void language plpgsql as $$
begin
  perform pg_temp.as_service();
  insert into claims select label, * from public.claim_bot_turn();
end $$;
-- Finishes a claimed turn. A failure first appends the runner's notice.
create function pg_temp.finish(label text, code text) returns boolean language plpgsql as $$
declare c claims;
begin
  select * into strict c from claims where claims.label = finish.label;
  perform pg_temp.as_service();
  if code is not null then
    perform public.append_bot_turn_message(c.turn_id, c.attempt_id, c.lease_id, gen_random_uuid(), 'system', 'notice',
      'Failed.', jsonb_build_object('code', 'bot_turn_failed', 'error_code', code, 'final', true, 'step', 0));
    return public.finish_bot_turn(c.turn_id, c.attempt_id, c.lease_id, 'failed', null, null, null, code, 'Detail.');
  end if;
  return public.finish_bot_turn(c.turn_id, c.attempt_id, c.lease_id, 'succeeded', 1, 1, 0.001);
end $$;
create function pg_temp.retry(label text, turn_id uuid, request_id uuid) returns jsonb language plpgsql as $$
declare result jsonb;
begin
  perform pg_temp.login(1);
  result := public.retry_bot_turn(pg_temp.bot_of(1), turn_id, request_id);
  insert into retried values (label, result) on conflict on constraint retried_pkey do update set result = excluded.result;
  return result;
end $$;
create function pg_temp.turn_of(label text) returns uuid language sql stable as $$
  select turn_id from claims where claims.label = turn_of.label
$$;

select pg_temp.post('m1', 'What failed today?');
select is(public.retry_bot_turn(pg_temp.bot_of(1), (select (message).turn_id from posted where label = 'm1'),
  pg_temp.id(801))->>'reason', 'not_failed', 'a queued turn cannot be retried');
select pg_temp.claim('t1');
select is(pg_temp.turn_of('t1'), (select (message).turn_id from posted where label = 'm1'), 'fixture: t1 answers m1');
select is(pg_temp.retry('running', pg_temp.turn_of('t1'), pg_temp.id(801))->>'reason', 'not_failed',
  'a running turn cannot be retried');
select ok(pg_temp.finish('t1', 'provider_unavailable'), 'fixture: t1 fails as provider_unavailable');

-- Who may retry.
select pg_temp.login(2);
set local role authenticated;
select throws_ok($$select public.retry_bot_turn(pg_temp.bot_of(1), pg_temp.turn_of('t1'), 'b0750000-0000-4000-8000-000000000801')$$,
  '42501', 'Bot is unavailable.', 'another member cannot retry the owner''s turn');
select is(public.retry_bot_turn(pg_temp.bot_of(2), pg_temp.turn_of('t1'), pg_temp.id(801))->>'reason', 'not_found',
  'a member naming the owner''s turn on their own bot finds nothing');
select throws_ok($$select public.retry_bot_turn(pg_temp.bot_of(2), null, 'b0750000-0000-4000-8000-000000000801')$$,
  '22023', null, 'a turn id is required');
select throws_ok($$select public.retry_bot_turn(pg_temp.bot_of(2), pg_temp.turn_of('t1'), null)$$,
  '22023', null, 'a request id is required');
reset role;
select set_config('request.jwt.claim.sub', '', true);
set local role authenticated;
select throws_ok($$select public.retry_bot_turn(pg_temp.bot_of(1), pg_temp.turn_of('t1'), 'b0750000-0000-4000-8000-000000000801')$$,
  '42501', null, 'a caller without a user id is refused');
reset role;
select is((select count(*) from public.bot_turns where bot_id = pg_temp.bot_of(1) and status = 'queued'), 0::bigint,
  'no refusal queued a turn');

-- The retry.
select is(pg_temp.retry('r1', pg_temp.turn_of('t1'), pg_temp.id(801))->>'status', 'queued',
  'the owner retries the newest failed turn');
create temp table r1 as
select t.* from public.bot_turns t where t.id = ((select result from retried where label = 'r1')->'turn'->>'id')::uuid;
grant select on r1 to authenticated, service_role;
select ok((select status = 'queued' and wake_reason = 'user_message' and retry_of_turn_id = pg_temp.turn_of('t1')
    and retry_request_id = pg_temp.id(801) and attempt_count = 0 from r1),
  'the retry is a new queued turn linked to the failed one');
select is((select (result->'turn'->>'retry_of_turn_id')::uuid from retried where label = 'r1'), pg_temp.turn_of('t1'),
  'the result names the turn it retries');
select is((select (message).turn_id from posted where label = 'm1'), pg_temp.turn_of('t1'),
  'the member message stays linked to the failed turn');
select is((select (message).turn_id from posted where label = 'm1'),
  (select turn_id from public.bot_messages where id = (select (message).id from posted where label = 'm1')),
  'history is not rewritten');
select is((select status from public.bot_turns where id = pg_temp.turn_of('t1')), 'failed'::public.bot_turn_status,
  'the failed turn stays failed');
select is(pg_temp.retry('r1-again', pg_temp.turn_of('t1'), pg_temp.id(801)),
  (select jsonb_set(result, '{replayed}', 'true') from retried where label = 'r1'),
  'repeating the request id returns the same retry');
select is((select count(*) from public.bot_turns where retry_of_turn_id = pg_temp.turn_of('t1')), 1::bigint,
  'a replay creates nothing');
select is(pg_temp.retry('r1-other', pg_temp.turn_of('t1'), pg_temp.id(802))->>'reason', 'already_retried',
  'a second retry of the same turn is refused');
select pg_temp.login(1);
select throws_ok($$select public.retry_bot_turn(pg_temp.bot_of(1), (select id from r1), 'b0750000-0000-4000-8000-000000000801')$$,
  'P0005', null, 'the same request id for another turn is a conflict');
select is((select count(*) from public.bot_turns where bot_id = pg_temp.bot_of(1) and status in ('queued', 'running')),
  1::bigint, 'one active turn');

-- The card gate and the context follow the link.
select ok(internal.bot_turn_has_member_message((select id from r1)),
  'the retry answers a member message, so it may propose cards');
select pg_temp.claim('r1');
select is(pg_temp.turn_of('r1'), (select id from r1), 'fixture: the retry is claimed like any turn');
create temp table r1_context as
select public.begin_bot_turn(turn_id, attempt_id, lease_id) as context from claims where label = 'r1';
select ok((select (context->>'writes_allowed')::boolean from r1_context), 'begin_bot_turn allows cards on the retry');
select is((select (context->>'member_message_sequence')::integer from r1_context),
  (select (message).sequence from posted where label = 'm1'), 'the retry reads the log up to the message it answers');
select is((select context->>'instructions_md' from r1_context), 'Answer in one short sentence.',
  'the turn context carries the saved instructions');

-- A message posted while the retry runs belongs to the next turn, not the retry.
select pg_temp.post('m2', 'Never mind, list my sessions.');
select ok((select (message).turn_id <> (select id from r1) from posted where label = 'm2'),
  'a message posted while the retry runs queues the next turn');
select is((select (public.begin_bot_turn(turn_id, attempt_id, lease_id)->>'member_message_sequence')::integer
    from claims where label = 'r1'),
  (select (message).sequence from posted where label = 'm1'), 'the running retry still stops at the message it answers');
select ok(pg_temp.finish('r1', 'turn_timeout'), 'fixture: the retry fails too');
select is(pg_temp.retry('after-m2', pg_temp.turn_of('r1'), pg_temp.id(803))->>'reason', 'newer_message',
  'after a later member message the failed retry cannot be retried');
select is(pg_temp.retry('t1-after-m2', pg_temp.turn_of('t1'), pg_temp.id(804))->>'reason', 'already_retried',
  'nor can the original turn');

-- The next turn fails for a reason the member cannot fix by retrying.
select pg_temp.claim('t2');
select ok(pg_temp.finish('t2', 'openrouter_key_missing'), 'fixture: t2 fails for want of a key');
select is(pg_temp.retry('t2', pg_temp.turn_of('t2'), pg_temp.id(805))->>'reason', 'not_retryable',
  'a missing key is not retried');
select is(pg_temp.retry('r1-not-newest', pg_temp.turn_of('r1'), pg_temp.id(806))->>'reason', 'not_newest',
  'only the newest failed turn can be retried');

-- A retry of a retry still answers the original message.
select pg_temp.post('m3', 'Try once more.');
select pg_temp.claim('t3');
select ok(pg_temp.finish('t3', 'internal_error'), 'fixture: t3 fails');
select is(pg_temp.retry('r3', pg_temp.turn_of('t3'), pg_temp.id(807))->>'status', 'queued', 'fixture: t3 retried');
select pg_temp.claim('r3');
select ok(pg_temp.finish('r3', 'provider_invalid_response'), 'fixture: its retry fails');
select is(pg_temp.retry('r3b', pg_temp.turn_of('r3'), pg_temp.id(808))->>'status', 'queued',
  'a failed retry can be retried in turn');
select is(internal.bot_turn_member_message_sequence(((select result from retried where label = 'r3b')->'turn'->>'id')::uuid),
  (select (message).sequence from posted where label = 'm3'), 'the second retry answers the original message');
select ok(internal.bot_turn_has_member_message(((select result from retried where label = 'r3b')->'turn'->>'id')::uuid),
  'the card gate follows the whole chain');
-- While the retry is queued, a new message joins it, as post_bot_message coalesces.
select pg_temp.post('m4', 'And summarize them.');
select is((select (message).turn_id from posted where label = 'm4'),
  ((select result from retried where label = 'r3b')->'turn'->>'id')::uuid, 'a new message joins the queued retry');
select is(internal.bot_turn_member_message_sequence(((select result from retried where label = 'r3b')->'turn'->>'id')::uuid),
  (select (message).sequence from posted where label = 'm4'), 'the retry then answers it too');
select is((select count(*) from public.bot_turns where bot_id = pg_temp.bot_of(1) and status = 'queued'), 1::bigint,
  'still one queued turn');
select pg_temp.claim('r3b');
select ok(pg_temp.finish('r3b', null), 'fixture: the retry succeeds');
select is(pg_temp.retry('r3b', pg_temp.turn_of('r3b'), pg_temp.id(809))->>'reason', 'not_failed',
  'a succeeded turn cannot be retried');

-- Eligibility per failure code: each code fails the newest turn, then a retry.
create temp table eligibility(code text primary key, outcome text);
grant all on eligibility to authenticated, service_role;
do $$
declare
  code text;
  outcome jsonb;
  n integer := 900;
begin
  foreach code in array array['openrouter_key_missing', 'openrouter_key_unreadable', 'openrouter_key_rejected',
    'openrouter_payment_required', 'provider_unavailable', 'provider_invalid_response', 'turn_timeout',
    'max_steps_exhausted', 'message_conflict', 'internal_error', 'lease_expired', 'some_future_code'] loop
    n := n + 1;
    perform pg_temp.post('e-' || code, 'Question for ' || code);
    perform pg_temp.claim('e-' || code);
    perform pg_temp.finish('e-' || code, code);
    outcome := pg_temp.retry('e-' || code, pg_temp.turn_of('e-' || code), pg_temp.id(n));
    insert into eligibility values (code, coalesce(outcome->>'reason', outcome->>'status'));
    if outcome->>'status' = 'queued' then
      perform pg_temp.claim('e-' || code || '-retry');
      perform pg_temp.finish('e-' || code || '-retry', null);
    end if;
  end loop;
end $$;
select set_eq($$select code, outcome from eligibility$$, $$values
  ('openrouter_key_missing', 'not_retryable'),
  ('openrouter_key_unreadable', 'not_retryable'),
  ('openrouter_key_rejected', 'not_retryable'),
  ('openrouter_payment_required', 'not_retryable'),
  ('provider_unavailable', 'queued'),
  ('provider_invalid_response', 'queued'),
  ('turn_timeout', 'queued'),
  ('max_steps_exhausted', 'queued'),
  ('message_conflict', 'queued'),
  ('internal_error', 'queued'),
  ('lease_expired', 'queued'),
  ('some_future_code', 'not_retryable')$$,
  'Try again is offered exactly for the retryable failure codes');

-- A canceled turn did not fail.
select pg_temp.post('m5', 'Hello?');
select pg_temp.claim('t5');
update public.bot_turns set status = 'canceled', finished_at = clock_timestamp(), error_code = 'authorization_revoked',
  error_detail = 'Revoked.' where id = pg_temp.turn_of('t5');
select is(pg_temp.retry('t5', pg_temp.turn_of('t5'), pg_temp.id(950))->>'reason', 'not_failed',
  'a canceled turn cannot be retried');

-- A failed turn that answered no member message has nothing to answer, and a
-- link to it would not open the card gate.
insert into public.bot_turns(id, bot_id, workspace_id, wake_reason, status, attempt_count, started_at, finished_at,
  error_code, error_detail)
values (pg_temp.id(960), pg_temp.bot_of(1), pg_temp.id(101), 'session_event', 'failed', 1, now(), now(),
  'internal_error', 'Failed.');
select is(pg_temp.retry('no-member', pg_temp.id(960), pg_temp.id(951))->>'reason', 'nothing_to_answer',
  'a failed turn without a member message has nothing to answer');
insert into public.bot_turns(id, bot_id, workspace_id, wake_reason, retry_of_turn_id, retry_request_id)
values (pg_temp.id(961), pg_temp.bot_of(1), pg_temp.id(101), 'user_message', pg_temp.id(960), pg_temp.id(952));
select ok(not internal.bot_turn_has_member_message(pg_temp.id(961)),
  'a link to a turn without a member message does not allow cards');
select is((public.begin_bot_turn(pg_temp.id(961), pg_temp.id(1), pg_temp.id(1))), null::jsonb,
  'fixture check: begin_bot_turn needs the lease');
delete from public.bot_turns where id = pg_temp.id(961);

-- One active turn: a retry is refused, not merged, while any turn is active.
select pg_temp.post('m6', 'Last one.');
select pg_temp.claim('t6');
select ok(pg_temp.finish('t6', 'turn_timeout'), 'fixture: t6 fails');
insert into public.bot_turns(id, bot_id, workspace_id, wake_reason)
values (pg_temp.id(962), pg_temp.bot_of(1), pg_temp.id(101), 'session_event');
select is(pg_temp.retry('busy', pg_temp.turn_of('t6'), pg_temp.id(953))->>'reason', 'turn_active',
  'a retry while another turn is queued is refused');
select is((select count(*) from public.bot_turns where bot_id = pg_temp.bot_of(1) and status = 'queued'), 1::bigint,
  'and creates no second queued turn');
delete from public.bot_turns where id = pg_temp.id(962);

-- Archived bots and deleting workspaces.
select is(pg_temp.retry('t6', pg_temp.turn_of('t6'), pg_temp.id(954))->>'status', 'queued', 'fixture: t6 retried');
update public.bots set status = 'archived' where id = pg_temp.bot_of(1);
select is(pg_temp.retry('t6-replay', pg_temp.turn_of('t6'), pg_temp.id(954))->>'replayed', 'true',
  'a stored retry is still returned after the bot was archived');
select pg_temp.login(1);
select throws_ok($$select public.retry_bot_turn(pg_temp.bot_of(1), pg_temp.turn_of('t6'), 'b0750000-0000-4000-8000-000000000955')$$,
  'P0003', 'Bot is archived.', 'an archived bot cannot retry');
update public.bots set status = 'active' where id = pg_temp.bot_of(1);
update public.workspaces set deletion_requested_at = now() where id = pg_temp.id(101);
select throws_ok($$select public.retry_bot_turn(pg_temp.bot_of(1), pg_temp.turn_of('t6'), 'b0750000-0000-4000-8000-000000000955')$$,
  'P0010', null, 'a deleting workspace cannot retry');
update public.workspaces set deletion_requested_at = null where id = pg_temp.id(101);

select * from finish();
rollback;
