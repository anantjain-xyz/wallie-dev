-- Migration: bot spend
--
-- Bot inference runs on the workspace's own OpenRouter key, so the workspace
-- pays. This migration records what every model call used and lets the
-- workspace limit it (docs/architecture/bots.md, "Spend").
--
-- 1. `public.bot_model_calls`, a usage ledger with one row per model call.
--    The runner opens the row before it sends the request
--    (`begin_bot_model_call`, which is also the spend check) and fills in the
--    usage after the response (`record_bot_model_call`). Opening is fenced
--    by the turn's live lease; recording is fenced by the attempt and lease
--    ids the row was opened with, so usage that arrives after the turn was
--    canceled, archived or lost its lease is still recorded, however the turn
--    ends. A row stays when its attempt loses the lease, so a call whose
--    answer never arrived still counts, with its usage not recorded. Usage is nullable per axis: null means not recorded, never
--    zero. `bot_turns.input_tokens/output_tokens/cost_usd` stay what the
--    finishing attempt measured (finish_bot_turn is unchanged); reports read
--    the ledger.
-- 2. `public.workspace_bot_spend_limits`: per member, per rolling 24 hours, a
--    US-dollar limit (unset by default: no limit) and a cap on model calls
--    (default 2,000, always on, because some models report no cost). Workspace
--    owners and admins set both with `set_workspace_bot_spend_limits`.
-- 3. The limits are enforced in SQL: `begin_bot_model_call` sums the member's
--    ledger over the last 24 hours across all of their bots in the workspace
--    and refuses the call when either limit is reached. Calls of one member
--    are serialized by an advisory lock, so the call cap is exact; the dollar
--    limit can be passed by the calls in flight when it is reached (one per
--    running turn of that member), because their cost is known only after
--    their answer.
-- 4. `get_bot_usage` reports tokens and cost from the ledger (only
--    `internal.bot_usage_window` changes), so attempts that lost their lease
--    are included. `get_my_bot_spend` gives a member their own last 24 hours
--    against the limits; `get_workspace_bot_spend` gives owners and admins
--    amounts per member and nothing else from anyone's bot.

set lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.bot_model_calls (
  id uuid not null default gen_random_uuid() primary key,
  bot_id uuid not null,
  workspace_id uuid not null,
  turn_id uuid not null,
  -- The attempt that made the call. With step, it makes begin and record idempotent.
  attempt_id uuid not null,
  -- The lease the call was begun under: record_bot_model_call's fencing token.
  -- Null only for rows carried over from before this table, which are recorded already.
  lease_id uuid,
  -- The runner's step index when the call was sent (botTurnRequestId's step).
  step integer not null check (step >= 0),
  -- The model id the runner requested; null only for rows carried over from before this table.
  model text check (model is null or (length(model) between 1 and 200 and model !~ '[[:cntrl:]]')),
  -- As OpenRouter reported them. Null means not recorded, never zero.
  input_tokens bigint check (input_tokens >= 0),
  output_tokens bigint check (output_tokens >= 0),
  cost_usd numeric check (cost_usd >= 0),
  -- When the call was begun: the rolling windows and the limits count from here.
  created_at timestamptz not null default clock_timestamp(),
  -- When record_bot_model_call stored the usage; null while the answer has not arrived, or if it never did.
  usage_recorded_at timestamptz,
  unique (turn_id, attempt_id, step),
  foreign key (bot_id, workspace_id) references public.bots(id, workspace_id) on delete cascade,
  foreign key (turn_id, bot_id) references public.bot_turns(id, bot_id) on delete cascade,
  check (usage_recorded_at is not null or num_nonnulls(input_tokens, output_tokens, cost_usd) = 0),
  check (lease_id is not null or usage_recorded_at is not null)
);

comment on table public.bot_model_calls is
  'Bot usage ledger: one row per model call, begun before the request and completed with what OpenRouter reported. Written only through begin_bot_model_call and record_bot_model_call. Rows survive a lost lease.';

create index bot_model_calls_bot_created_idx on public.bot_model_calls (bot_id, created_at);
create index bot_model_calls_workspace_created_idx on public.bot_model_calls (workspace_id, created_at);

create table public.workspace_bot_spend_limits (
  workspace_id uuid not null primary key references public.workspaces(id) on delete cascade,
  -- US dollars per member per rolling 24 hours, whole cents; null means no limit.
  member_daily_limit_usd numeric check (member_daily_limit_usd is null or (
    member_daily_limit_usd >= 0.01 and member_daily_limit_usd <= 10000
    and member_daily_limit_usd = round(member_daily_limit_usd, 2))),
  -- Model calls per member per rolling 24 hours. Always on.
  member_daily_model_calls integer not null check (member_daily_model_calls between 1 and 100000),
  -- Saves so far; a workspace without a row is at revision 0.
  revision integer not null check (revision >= 1),
  updated_by_member_id uuid references public.workspace_members(id) on delete set null,
  updated_at timestamptz not null default now()
);

comment on table public.workspace_bot_spend_limits is
  'Bot spend limits per member per rolling 24 hours. No row means no dollar limit and the default call cap. Written only through set_workspace_bot_spend_limits by owners and admins.';

alter table public.bot_model_calls enable row level security;
alter table public.workspace_bot_spend_limits enable row level security;

revoke all on table public.bot_model_calls from public, anon, authenticated, service_role;
revoke all on table public.workspace_bot_spend_limits from public, anon, authenticated, service_role;

-- The owner may read their own bot's ledger, except the attempt and lease ids
-- (fencing tokens, as on bot_turns). Owners and admins read only aggregates, through
-- get_workspace_bot_spend.
grant select (
  id, bot_id, workspace_id, turn_id, step, model, input_tokens, output_tokens, cost_usd, created_at,
  usage_recorded_at
) on table public.bot_model_calls to authenticated;
grant select on table public.bot_model_calls to service_role;
create policy bot_model_calls_owner_read on public.bot_model_calls
  for select to authenticated using (internal.can_access_bot(bot_id));
-- Members read the limits through get_workspace_bot_spend_limits and get_my_bot_spend.
grant select on table public.workspace_bot_spend_limits to service_role;

comment on column public.bot_turns.input_tokens is
  'Input tokens the finishing attempt reported; null when unavailable. Every model call, including those of attempts that lost their lease, is in bot_model_calls.';

-- Turns that finished before the ledger existed: one row each with the
-- finishing attempt's totals, at the time the turn finished, so the reports
-- and the 24-hour limits do not drop them. A turn that recorded zero on every
-- axis made no billed call and is left out; canceled turns are left out
-- because whether they called the model is unknown. The call count of a
-- carried-over turn is a lower bound (one call).
insert into public.bot_model_calls (bot_id, workspace_id, turn_id, attempt_id, step, model, input_tokens,
  output_tokens, cost_usd, created_at, usage_recorded_at)
select turn.bot_id, turn.workspace_id, turn.id, turn.attempt_id, 0,
  (select left(message.payload->>'model', 200) from public.bot_messages message
    where message.turn_id = turn.id and message.author = 'bot' and message.kind = 'message'
      and message.payload->'final' = 'true'::jsonb and jsonb_typeof(message.payload->'model') = 'string'
      and length(message.payload->>'model') > 0 and message.payload->>'model' !~ '[[:cntrl:]]'
    order by message.sequence desc limit 1),
  turn.input_tokens, turn.output_tokens, turn.cost_usd, turn.finished_at, turn.finished_at
from public.bot_turns turn
where turn.status in ('succeeded', 'failed') and turn.attempt_id is not null
  and turn.finished_at >= now() - interval '30 days'
  and not (turn.input_tokens is not distinct from 0 and turn.output_tokens is not distinct from 0
    and turn.cost_usd is not distinct from 0);

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------

-- The bounds of the limits. Mirrored by BOT_SPEND_LIMITS in
-- src/lib/bots/spend-contracts.ts; pgTAP and the unit tests pin both.
create function internal.bot_spend_bounds(
  out default_daily_model_calls integer,
  out max_daily_model_calls integer,
  out min_daily_limit_usd numeric,
  out max_daily_limit_usd numeric
)
    language sql immutable
    set search_path to ''
    as $$
  select 2000, 100000, 0.01::numeric, 10000::numeric
$$;

revoke all on function internal.bot_spend_bounds() from public, anon, authenticated, service_role;

-- The limits in force for a workspace: its row, or no dollar limit and the
-- default call cap at revision 0.
create function internal.workspace_bot_spend_limits_of(
  p_workspace_id uuid,
  out daily_limit_usd numeric,
  out daily_model_calls integer,
  out revision integer,
  out updated_at timestamptz
)
    language sql stable
    set search_path to ''
    as $$
  select stored.member_daily_limit_usd,
    coalesce(stored.member_daily_model_calls,
      (select bounds.default_daily_model_calls from internal.bot_spend_bounds() bounds)),
    coalesce(stored.revision, 0),
    stored.updated_at
  from (select 1) anchor
  left join public.workspace_bot_spend_limits stored on stored.workspace_id = p_workspace_id
$$;

revoke all on function internal.workspace_bot_spend_limits_of(uuid) from public, anon, authenticated, service_role;

-- {sum, recorded_calls, not_recorded_calls} for one usage axis.
create function internal.bot_spend_axis(p_sum numeric, p_recorded bigint, p_calls bigint)
returns jsonb
    language sql immutable
    set search_path to ''
    as $$
  select jsonb_build_object('sum', p_sum, 'recorded_calls', p_recorded, 'not_recorded_calls', p_calls - p_recorded)
$$;

revoke all on function internal.bot_spend_axis(numeric, bigint, bigint) from public, anon, authenticated, service_role;

-- What one member's bots in a workspace used since p_since: model calls, how
-- many of their bots made them, and per axis the sum over the calls that
-- recorded it and how many did.
create function internal.bot_member_spend(p_workspace_id uuid, p_member_id uuid, p_since timestamptz)
returns table (
  model_calls bigint,
  bots bigint,
  input_tokens numeric,
  input_recorded bigint,
  output_tokens numeric,
  output_recorded bigint,
  cost_usd numeric,
  cost_recorded bigint
)
    language sql stable
    set search_path to ''
    as $$
  select count(*), count(distinct call.bot_id),
    sum(call.input_tokens), count(call.input_tokens),
    sum(call.output_tokens), count(call.output_tokens),
    sum(call.cost_usd), count(call.cost_usd)
  from public.bot_model_calls call
  join public.bots bot on bot.id = call.bot_id and bot.workspace_id = call.workspace_id
  where call.workspace_id = p_workspace_id and bot.owner_member_id = p_member_id
    and call.created_at >= p_since
$$;

revoke all on function internal.bot_member_spend(uuid, uuid, timestamptz) from public, anon, authenticated, service_role;

-- When a member who reached a limit can call again if nothing more is spent:
-- 24 hours after the call whose ageing out brings the window below the limit.
-- Null for a limit that is not reached (or unset). Calls whose cost was not
-- recorded count as zero toward the dollar limit.
create function internal.bot_member_spend_retry_at(
  p_workspace_id uuid,
  p_member_id uuid,
  p_since timestamptz,
  p_daily_limit_usd numeric,
  p_daily_model_calls integer,
  out spend_retry_at timestamptz,
  out calls_retry_at timestamptz
)
    language sql stable
    set search_path to ''
    as $$
  with ordered as (
    select call.created_at,
      row_number() over (order by call.created_at, call.id) as position,
      count(*) over () as calls,
      sum(coalesce(call.cost_usd, 0)) over () as total,
      sum(coalesce(call.cost_usd, 0)) over (order by call.created_at, call.id rows unbounded preceding) as aged
    from public.bot_model_calls call
    join public.bots bot on bot.id = call.bot_id and bot.workspace_id = call.workspace_id
    where call.workspace_id = p_workspace_id and bot.owner_member_id = p_member_id
      and call.created_at >= p_since
  )
  select
    (select min(ordered.created_at) from ordered
      where p_daily_limit_usd is not null and ordered.total >= p_daily_limit_usd
        and ordered.total - ordered.aged < p_daily_limit_usd) + interval '24 hours',
    (select ordered.created_at from ordered
      where ordered.calls >= p_daily_model_calls and ordered.position = ordered.calls - p_daily_model_calls + 1)
      + interval '24 hours'
$$;

revoke all on function internal.bot_member_spend_retry_at(uuid, uuid, timestamptz, numeric, integer)
  from public, anon, authenticated, service_role;

-- A member's last 24 hours against the limits, as get_my_bot_spend and the
-- refusals of begin_bot_model_call report it.
create function internal.bot_member_spend_report(p_workspace_id uuid, p_member_id uuid, p_now timestamptz)
returns jsonb
    language plpgsql stable
    set search_path to ''
    as $$
declare
  since timestamptz := p_now - interval '24 hours';
  limits record;
  spend record;
  retry record;
begin
  select l.* into limits from internal.workspace_bot_spend_limits_of(p_workspace_id) l;
  select s.* into spend from internal.bot_member_spend(p_workspace_id, p_member_id, since) s;
  select r.* into retry from internal.bot_member_spend_retry_at(p_workspace_id, p_member_id, since,
    limits.daily_limit_usd, limits.daily_model_calls) r;
  return jsonb_build_object(
    'as_of', p_now,
    'since', since,
    'limits', jsonb_build_object(
      'daily_limit_usd', limits.daily_limit_usd,
      'daily_model_calls', limits.daily_model_calls,
      'default_daily_model_calls', (select bounds.default_daily_model_calls from internal.bot_spend_bounds() bounds)
    ),
    'bots', spend.bots,
    'model_calls', spend.model_calls,
    'input_tokens', internal.bot_spend_axis(spend.input_tokens, spend.input_recorded, spend.model_calls),
    'output_tokens', internal.bot_spend_axis(spend.output_tokens, spend.output_recorded, spend.model_calls),
    'cost_usd', internal.bot_spend_axis(spend.cost_usd, spend.cost_recorded, spend.model_calls),
    'spend_limit_reached', limits.daily_limit_usd is not null and coalesce(spend.cost_usd, 0) >= limits.daily_limit_usd,
    'call_limit_reached', spend.model_calls >= limits.daily_model_calls,
    'spend_retry_at', retry.spend_retry_at,
    'calls_retry_at', retry.calls_retry_at
  );
end;
$$;

revoke all on function internal.bot_member_spend_report(uuid, uuid, timestamptz)
  from public, anon, authenticated, service_role;

-- Unchanged contract from 20261220204100_bot_settings.sql except that tokens
-- and cost come from the ledger: per axis the exact sum over the model calls
-- begun in [p_since, now] that recorded it, how many calls recorded it, and
-- how many did not (including a call whose answer has not arrived yet).
-- `model_calls` counts those calls; `turns` still counts finished turns.
create or replace function internal.bot_usage_window(p_bot_id uuid, p_window text, p_since timestamptz)
returns jsonb
    language sql stable
    set search_path to ''
    as $$
  select jsonb_build_object(
    'window', p_window,
    'since', p_since,
    'turns', (
      select jsonb_build_object(
        'finished', count(*),
        'succeeded', count(*) filter (where turn.status = 'succeeded'),
        'failed', count(*) filter (where turn.status = 'failed'),
        'canceled', count(*) filter (where turn.status = 'canceled')
      )
      from public.bot_turns turn
      where turn.bot_id = p_bot_id
        and turn.status in ('succeeded', 'failed', 'canceled')
        and turn.finished_at >= p_since
    ),
    'model_calls', count(*),
    'input_tokens', internal.bot_spend_axis(sum(call.input_tokens), count(call.input_tokens), count(*)),
    'output_tokens', internal.bot_spend_axis(sum(call.output_tokens), count(call.output_tokens), count(*)),
    'cost_usd', internal.bot_spend_axis(sum(call.cost_usd), count(call.cost_usd), count(*))
  )
  from public.bot_model_calls call
  where call.bot_id = p_bot_id
    and call.created_at >= p_since
$$;

revoke all on function internal.bot_usage_window(uuid, text, timestamptz) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Worker RPCs (service role only)
-- ---------------------------------------------------------------------------

-- Asks whether the turn's owner may make one more model call, and opens its
-- ledger row when they may. The runner calls it before every model call, with
-- the step it is at and the model id it will request. Answers
--   {status: 'allowed', replayed, call_id}
--   {status: 'refused', code: 'bot_spend_limit_reached' | 'bot_call_limit_reached',
--    retry_at, spend: <internal.bot_member_spend_report>}
-- A refusal writes nothing. When both limits are reached, the code is the one
-- that clears later, so retry_at is when both have cleared.
--
-- Fenced like the other turn RPCs: internal.bot_turn_owner (PT409 when the
-- lease is lost, 42501 when the owner lost access). The same (turn, attempt,
-- step) answers the row already begun (replayed) without checking the limits
-- again; a different model for it is P0005. A non-negative step and a model
-- id of 1-200 characters without control characters are required (22023).
--
-- Lock order: an advisory lock per member (so the turns of one member check
-- and insert one at a time, which makes the call cap exact), then the turn
-- row (share).
create function public.begin_bot_model_call(
  p_turn_id uuid,
  p_attempt_id uuid,
  p_lease_id uuid,
  p_step integer,
  p_model text
) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  owner public.workspace_members;
  turn public.bot_turns;
  prior public.bot_model_calls;
  opened public.bot_model_calls;
  measured_at timestamptz := now();
  report jsonb;
  spend_reached boolean;
  calls_reached boolean;
  code text;
begin
  owner := internal.bot_turn_owner(p_turn_id, p_attempt_id, p_lease_id);
  if p_step is null or p_step < 0 or p_model is null or length(p_model) not between 1 and 200
    or p_model ~ '[[:cntrl:]]' then
    raise exception 'A non-negative step and a model id are required.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('wallie.bot-member-spend:' || owner.id::text, 0));
  select t.* into turn from public.bot_turns t
  where (t.id, t.attempt_id, t.lease_id) = (p_turn_id, p_attempt_id, p_lease_id)
    and t.status = 'running' and t.lease_expires_at > clock_timestamp()
  for share;
  if not found then
    raise exception 'Bot turn lease is no longer held.' using errcode = 'PT409';
  end if;

  select call.* into prior from public.bot_model_calls call
  where (call.turn_id, call.attempt_id, call.step) = (p_turn_id, p_attempt_id, p_step);
  if found then
    if prior.model is distinct from p_model then
      raise exception 'This model call was already begun for a different model.' using errcode = 'P0005';
    end if;
    return jsonb_build_object('status', 'allowed', 'replayed', true, 'call_id', prior.id);
  end if;

  report := internal.bot_member_spend_report(turn.workspace_id, owner.id, measured_at);
  spend_reached := (report->>'spend_limit_reached')::boolean;
  calls_reached := (report->>'call_limit_reached')::boolean;
  if spend_reached or calls_reached then
    code := case
      when not spend_reached then 'bot_call_limit_reached'
      when not calls_reached then 'bot_spend_limit_reached'
      when (report->>'calls_retry_at')::timestamptz > (report->>'spend_retry_at')::timestamptz
        then 'bot_call_limit_reached'
      else 'bot_spend_limit_reached'
    end;
    return jsonb_build_object('status', 'refused', 'code', code,
      'retry_at', case code when 'bot_call_limit_reached' then report->'calls_retry_at' else report->'spend_retry_at' end,
      'spend', report);
  end if;

  insert into public.bot_model_calls (bot_id, workspace_id, turn_id, attempt_id, lease_id, step, model)
  values (turn.bot_id, turn.workspace_id, turn.id, p_attempt_id, p_lease_id, p_step, p_model)
  returning * into opened;
  return jsonb_build_object('status', 'allowed', 'replayed', false, 'call_id', opened.id);
end;
$$;

revoke all on function public.begin_bot_model_call(uuid, uuid, uuid, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function public.begin_bot_model_call(uuid, uuid, uuid, integer, text) to service_role;

-- Stores what OpenRouter reported for a call begun with begin_bot_model_call
-- under the same (turn, attempt, step): input tokens, output tokens and cost
-- in US dollars, each null when the response did not report it. Answers
-- {status: 'recorded', replayed}. Recording the same values again is a
-- replay; different values for a call already recorded are P0005; a call
-- that was never begun is P0002; a negative value is 22023.
--
-- Fenced by the attempt and lease ids the row was begun under (PT409 for
-- another lease), not by the turn's live lease or the owner's authority: a
-- call that was made is accounted for even if, before its answer arrived, the
-- turn finished, was canceled (an archived bot), lost its lease or the owner
-- lost access. Each row is recorded at most once. Locks only the ledger row.
create function public.record_bot_model_call(
  p_turn_id uuid,
  p_attempt_id uuid,
  p_lease_id uuid,
  p_step integer,
  p_input_tokens bigint default null,
  p_output_tokens bigint default null,
  p_cost_usd numeric default null
) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  call public.bot_model_calls;
begin
  if p_step is null or p_step < 0 or p_input_tokens < 0 or p_output_tokens < 0 or p_cost_usd < 0 then
    raise exception 'A non-negative step and non-negative usage are required.' using errcode = '22023';
  end if;
  select c.* into call from public.bot_model_calls c
  where (c.turn_id, c.attempt_id, c.step) = (p_turn_id, p_attempt_id, p_step)
  for update;
  if not found then
    raise exception 'No model call was begun for this step.' using errcode = 'P0002';
  end if;
  -- The row's own lease, not the turn's: the call was made and billed even if
  -- the turn has since finished, been canceled or lost its lease.
  if call.lease_id is distinct from p_lease_id then
    raise exception 'This model call was begun under another lease.' using errcode = 'PT409';
  end if;
  if call.usage_recorded_at is not null then
    if (call.input_tokens, call.output_tokens, call.cost_usd)
      is distinct from (p_input_tokens, p_output_tokens, p_cost_usd) then
      raise exception 'This model call''s usage was already recorded with different values.' using errcode = 'P0005';
    end if;
    return jsonb_build_object('status', 'recorded', 'replayed', true);
  end if;

  update public.bot_model_calls c set input_tokens = p_input_tokens, output_tokens = p_output_tokens,
    cost_usd = p_cost_usd, usage_recorded_at = clock_timestamp()
  where c.id = call.id;
  return jsonb_build_object('status', 'recorded', 'replayed', false);
end;
$$;

revoke all on function public.record_bot_model_call(uuid, uuid, uuid, integer, bigint, bigint, numeric)
  from public, anon, authenticated, service_role;
grant execute on function public.record_bot_model_call(uuid, uuid, uuid, integer, bigint, bigint, numeric)
  to service_role;

-- ---------------------------------------------------------------------------
-- Authenticated RPCs
-- ---------------------------------------------------------------------------

-- The caller's own bot spend in the bot's workspace over the last 24 hours,
-- across all of their bots there, with the limits in force
-- (internal.bot_member_spend_report). Owner of the bot only (42501), as
-- get_bot_usage; allowed on an archived bot and a deleting workspace.
create function public.get_my_bot_spend(p_bot_id uuid)
returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  bot public.bots;
begin
  if auth.uid() is null or p_bot_id is null then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  select b.* into bot from public.bots b where b.id = p_bot_id;
  if not found or not internal.can_access_bot(bot.id) then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  return internal.bot_member_spend_report(bot.workspace_id, bot.owner_member_id, now());
end;
$$;

revoke all on function public.get_my_bot_spend(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_my_bot_spend(uuid) to authenticated;

-- The workspace's bot spend limits: {daily_limit_usd (null: no limit),
-- daily_model_calls, default_daily_model_calls, bounds, revision (0 when
-- never saved), updated_at, can_manage}. Any active human member (42501
-- otherwise), so everyone can see the limits that apply to them.
create function public.get_workspace_bot_spend_limits(p_workspace_id uuid)
returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  member public.workspace_members;
  limits record;
  bounds record;
begin
  if auth.uid() is null or p_workspace_id is null then
    raise exception 'Active human membership required.' using errcode = '42501';
  end if;
  select m.* into member from public.workspace_members m
  where m.workspace_id = p_workspace_id and m.user_id = auth.uid() and m.kind = 'human' and m.is_active;
  if not found then
    raise exception 'Active human membership required.' using errcode = '42501';
  end if;
  select l.* into limits from internal.workspace_bot_spend_limits_of(p_workspace_id) l;
  select b.* into bounds from internal.bot_spend_bounds() b;
  return jsonb_build_object(
    'daily_limit_usd', limits.daily_limit_usd,
    'daily_model_calls', limits.daily_model_calls,
    'default_daily_model_calls', bounds.default_daily_model_calls,
    'bounds', jsonb_build_object(
      'min_daily_limit_usd', bounds.min_daily_limit_usd,
      'max_daily_limit_usd', bounds.max_daily_limit_usd,
      'max_daily_model_calls', bounds.max_daily_model_calls
    ),
    'revision', limits.revision,
    'updated_at', limits.updated_at,
    'can_manage', member.role in ('owner', 'admin')
  );
end;
$$;

revoke all on function public.get_workspace_bot_spend_limits(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_workspace_bot_spend_limits(uuid) to authenticated;

-- Sets the workspace's bot spend limits and answers what
-- get_workspace_bot_spend_limits answers. Workspace owners and admins only
-- (42501), authorized before any other lock. p_daily_limit_usd is US dollars
-- per member per rolling 24 hours in whole cents from 0.01 to 10,000, or null
-- for no limit; p_daily_model_calls is 1 to 100,000 (22023 otherwise).
-- p_expected_revision is the revision the caller read (PT409 otherwise),
-- unless the values are already in force, which succeeds without a new
-- revision. A deleting workspace is P0010. Takes effect at the next model
-- call of every member.
create function public.set_workspace_bot_spend_limits(
  p_workspace_id uuid,
  p_daily_limit_usd numeric,
  p_daily_model_calls integer,
  p_expected_revision integer
) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  member public.workspace_members;
  bounds record;
  limits record;
begin
  if auth.uid() is null or p_workspace_id is null then
    raise exception 'Workspace owner or admin required.' using errcode = '42501';
  end if;
  select m.* into member from public.workspace_members m
  where m.workspace_id = p_workspace_id and m.user_id = auth.uid() and m.kind = 'human' and m.is_active
    and m.role in ('owner', 'admin')
  for share;
  if not found then
    raise exception 'Workspace owner or admin required.' using errcode = '42501';
  end if;
  select b.* into bounds from internal.bot_spend_bounds() b;
  if p_daily_model_calls is null or p_daily_model_calls not between 1 and bounds.max_daily_model_calls then
    raise exception 'The model call limit must be a whole number from 1 to %.', bounds.max_daily_model_calls
      using errcode = '22023';
  end if;
  if p_daily_limit_usd is not null and (p_daily_limit_usd < bounds.min_daily_limit_usd
    or p_daily_limit_usd > bounds.max_daily_limit_usd or p_daily_limit_usd <> round(p_daily_limit_usd, 2)) then
    raise exception 'The spend limit must be whole cents from % to % US dollars, or none.',
      bounds.min_daily_limit_usd, bounds.max_daily_limit_usd using errcode = '22023';
  end if;
  if p_expected_revision is null or p_expected_revision < 0 then
    raise exception 'The revision the limits replace is required.' using errcode = '22023';
  end if;
  perform internal.assert_workspace_accepts_work(p_workspace_id);
  -- One save per workspace at a time, including the first insert.
  perform pg_advisory_xact_lock(hashtextextended('wallie.bot-spend-limits:' || p_workspace_id::text, 0));

  select l.* into limits from internal.workspace_bot_spend_limits_of(p_workspace_id) l;
  if limits.daily_limit_usd is not distinct from p_daily_limit_usd
    and limits.daily_model_calls = p_daily_model_calls then
    return public.get_workspace_bot_spend_limits(p_workspace_id);
  end if;
  if limits.revision <> p_expected_revision then
    raise exception 'The limits changed since they were read. Reload before saving.' using errcode = 'PT409';
  end if;

  insert into public.workspace_bot_spend_limits (workspace_id, member_daily_limit_usd, member_daily_model_calls,
    revision, updated_by_member_id, updated_at)
  values (p_workspace_id, p_daily_limit_usd, p_daily_model_calls, 1, member.id, now())
  on conflict (workspace_id) do update set
    member_daily_limit_usd = excluded.member_daily_limit_usd,
    member_daily_model_calls = excluded.member_daily_model_calls,
    revision = workspace_bot_spend_limits.revision + 1,
    updated_by_member_id = excluded.updated_by_member_id,
    updated_at = excluded.updated_at;
  return public.get_workspace_bot_spend_limits(p_workspace_id);
end;
$$;

revoke all on function public.set_workspace_bot_spend_limits(uuid, numeric, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.set_workspace_bot_spend_limits(uuid, numeric, integer, integer) to authenticated;

-- One window of the workspace view: totals and, per member, amounts only.
-- Members are listed by cost (unrecorded last), then calls, at most 100.
create function internal.workspace_bot_spend_window(p_workspace_id uuid, p_window text, p_since timestamptz)
returns jsonb
    language sql stable
    set search_path to ''
    as $$
  with per_member as (
    select bot.owner_member_id as member_id,
      count(*) as model_calls, count(distinct call.bot_id) as bots,
      sum(call.input_tokens) as input_sum, count(call.input_tokens) as input_recorded,
      sum(call.output_tokens) as output_sum, count(call.output_tokens) as output_recorded,
      sum(call.cost_usd) as cost_sum, count(call.cost_usd) as cost_recorded
    from public.bot_model_calls call
    join public.bots bot on bot.id = call.bot_id and bot.workspace_id = call.workspace_id
    where call.workspace_id = p_workspace_id and call.created_at >= p_since
    group by bot.owner_member_id
  ), ranked as (
    select per_member.*, member.full_name, member.username, member.is_active,
      row_number() over (order by per_member.cost_sum desc nulls last, per_member.model_calls desc,
        per_member.member_id) as position
    from per_member
    join public.workspace_members member on member.id = per_member.member_id
      and member.workspace_id = p_workspace_id
  )
  select jsonb_build_object(
    'window', p_window,
    'since', p_since,
    'totals', jsonb_build_object(
      'members', count(*),
      'bots', coalesce(sum(ranked.bots), 0),
      'model_calls', coalesce(sum(ranked.model_calls), 0),
      'input_tokens', internal.bot_spend_axis(sum(ranked.input_sum), coalesce(sum(ranked.input_recorded), 0)::bigint,
        coalesce(sum(ranked.model_calls), 0)::bigint),
      'output_tokens', internal.bot_spend_axis(sum(ranked.output_sum),
        coalesce(sum(ranked.output_recorded), 0)::bigint, coalesce(sum(ranked.model_calls), 0)::bigint),
      'cost_usd', internal.bot_spend_axis(sum(ranked.cost_sum), coalesce(sum(ranked.cost_recorded), 0)::bigint,
        coalesce(sum(ranked.model_calls), 0)::bigint)
    ),
    'members', coalesce(jsonb_agg(jsonb_build_object(
        'member_id', ranked.member_id,
        'name', left(coalesce(nullif(btrim(ranked.full_name), ''), nullif(btrim(ranked.username), '')), 200),
        'active', ranked.is_active,
        'bots', ranked.bots,
        'model_calls', ranked.model_calls,
        'input_tokens', internal.bot_spend_axis(ranked.input_sum, ranked.input_recorded, ranked.model_calls),
        'output_tokens', internal.bot_spend_axis(ranked.output_sum, ranked.output_recorded, ranked.model_calls),
        'cost_usd', internal.bot_spend_axis(ranked.cost_sum, ranked.cost_recorded, ranked.model_calls)
      ) order by ranked.position) filter (where ranked.position <= 100), '[]'::jsonb),
    'members_has_more', count(*) > 100
  )
  from ranked
$$;

revoke all on function internal.workspace_bot_spend_window(uuid, text, timestamptz)
  from public, anon, authenticated, service_role;

-- Bot spend of the whole workspace for its owners and admins (42501 for
-- anyone else, including the members whose spend it is): for the last 24
-- hours, 7 days and 30 days, totals and per member their name, whether they
-- are active, how many of their bots made calls, model calls, tokens and
-- cost, each with how many calls did not record it. Amounts only: no bot
-- names or ids, instructions, notes, messages or anything else from a
-- member's bot. Allowed in a deleting workspace, as reading is.
create function public.get_workspace_bot_spend(p_workspace_id uuid)
returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  measured_at timestamptz := now();
begin
  if auth.uid() is null or p_workspace_id is null then
    raise exception 'Workspace owner or admin required.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.workspace_members m
    where m.workspace_id = p_workspace_id and m.user_id = auth.uid() and m.kind = 'human' and m.is_active
      and m.role in ('owner', 'admin')) then
    raise exception 'Workspace owner or admin required.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'as_of', measured_at,
    'windows', jsonb_build_array(
      internal.workspace_bot_spend_window(p_workspace_id, '24h', measured_at - interval '24 hours'),
      internal.workspace_bot_spend_window(p_workspace_id, '7d', measured_at - interval '7 days'),
      internal.workspace_bot_spend_window(p_workspace_id, '30d', measured_at - interval '30 days')
    )
  );
end;
$$;

revoke all on function public.get_workspace_bot_spend(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_workspace_bot_spend(uuid) to authenticated;
