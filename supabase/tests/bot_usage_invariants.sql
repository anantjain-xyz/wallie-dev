-- Bot usage totals over generated ledgers: every shape of turn, attempt and
-- recorded or missing usage, on both sides of the window's edge.
begin;
create extension if not exists pgtap with schema extensions;
select plan(2);

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('b0790000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
-- A repeatable number from 0 to below `bound`.
create function pg_temp.pick(seed text, bound integer) returns integer language sql immutable as $$
  select (('x' || substr(md5(seed), 1, 7))::bit(28)::integer) % bound
$$;

insert into auth.users(id, email) values (pg_temp.id(1), 'bot-usage-invariants@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.id(101), 'bot-usage-invariants', 'Bot usage');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active)
values (pg_temp.id(1), pg_temp.id(101), pg_temp.id(1), 'human', 'owner', true);
insert into public.bots(id, workspace_id, owner_member_id, name, is_default)
select pg_temp.id(200 + b), pg_temp.id(101), pg_temp.id(1), 'Bot ' || b, false from generate_series(1, 12) b;

-- The calls each bot made: up to 9 turns of 1 to 3 attempts with 0 to 3 calls
-- each, 0 to 47 hours ago. An axis that the provider did not report is null.
create temp table made as
select b as bot, t as turn, a as attempt, attempts, s as step,
  now() - make_interval(hours => pg_temp.pick(format('at %s %s', b, t), 48)) as at,
  case when pg_temp.pick(format('i %s %s %s %s', b, t, a, s), 5) > 0
    then pg_temp.pick(format('in %s %s %s %s', b, t, a, s), 9000)::bigint end as input,
  case when pg_temp.pick(format('o %s %s %s %s', b, t, a, s), 5) > 0
    then pg_temp.pick(format('out %s %s %s %s', b, t, a, s), 900)::bigint end as output,
  case when pg_temp.pick(format('c %s %s %s %s', b, t, a, s), 5) > 0
    then pg_temp.pick(format('cost %s %s %s %s', b, t, a, s), 100000) / 1e7 end as cost
from generate_series(1, 12) b
cross join lateral generate_series(1, pg_temp.pick('turns ' || b, 10)) t
cross join lateral (select 1 + pg_temp.pick(format('attempts %s %s', b, t), 3) as attempts) n
cross join lateral generate_series(1, attempts) a
cross join lateral generate_series(1, pg_temp.pick(format('calls %s %s %s', b, t, a), 4)) s;

-- Finished turns keep the usage of their last attempt only, as finish_bot_turn does.
insert into public.bot_turns(id, bot_id, workspace_id, wake_reason, status, attempt_count, started_at, finished_at,
  error_code, input_tokens, output_tokens, cost_usd)
select pg_temp.id(1000 + bot * 10 + turn), pg_temp.id(200 + bot), pg_temp.id(101), 'user_message', status, attempts,
  at, at, case when status <> 'succeeded' then 'internal_error' end,
  input, output, cost
from (
  select bot, turn, attempts, at,
    (array['succeeded', 'failed', 'canceled'])[1 + pg_temp.pick(format('status %s %s', bot, turn), 3)]::public.bot_turn_status status,
    sum(made.input) filter (where attempt = attempts) input,
    sum(made.output) filter (where attempt = attempts) output,
    sum(made.cost) filter (where attempt = attempts) cost
  from made group by bot, turn, attempts, at
) turns;
insert into public.bot_model_calls(bot_id, workspace_id, turn_id, attempt_id, lease_id, step, model,
  input_tokens, output_tokens, cost_usd, created_at, usage_recorded_at)
select pg_temp.id(200 + bot), pg_temp.id(101), pg_temp.id(1000 + bot * 10 + turn),
  md5(format('%s %s %s', bot, turn, attempt))::uuid, gen_random_uuid(), step, 'vendor/small-model',
  input, output, cost, at, case when num_nonnulls(input, output, cost) > 0 then at end
from made;

select cmp_ok(
  (select count(distinct (bot, turn))::integer from made m
   where attempt < attempts and num_nonnulls(input, output, cost) > 0 and at >= now() - interval '24 hours'),
  '>', 5, 'fixture: lost attempts made calls inside the window');

-- Fix: 36d42545 (#1299)
select is(
  (select count(*)::integer
   from generate_series(1, 12) b
   cross join (values (1), (6), (24), (30), (72)) w(hours)
   cross join lateral (select now() - make_interval(hours => hours) as since) edge
   cross join lateral (select internal.bot_usage_window(pg_temp.id(200 + b), 'window', since) as reported) r
   cross join lateral (
     select count(*) as calls, sum(input) as input, sum(output) as output, sum(cost) as cost
     from made where bot = b and at >= since
   ) spent
   where (reported ->> 'model_calls')::bigint is distinct from spent.calls
     or (reported #>> '{input_tokens,sum}')::numeric is distinct from spent.input
     or (reported #>> '{output_tokens,sum}')::numeric is distinct from spent.output
     or (reported #>> '{cost_usd,sum}')::numeric is distinct from spent.cost),
  0, 'a bot''s usage in any window sums every model call begun in it, of finished and lost attempts alike');

select * from finish();
rollback;
