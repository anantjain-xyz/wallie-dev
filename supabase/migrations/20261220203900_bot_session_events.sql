-- Migration: bot_session_events
--
-- Session-event notices and an unread marker for bots
-- (docs/architecture/bots.md, "Session-event notices" and "Unread"). No model
-- call and no bot turn: when something happens to a session that needs a
-- bot's owner, a compact system notice is appended to that owner's bot log.
--
-- 1. `internal.bot_session_events`: an outbox. Five narrow AFTER triggers on
--    `sessions`, `agent_jobs` and `session_specification_clarifications`
--    insert one small row each and do nothing else: no lock on a bot row, no
--    recipient computation, no read. A session, job or run transition never
--    waits on or fails because of a bot.
-- 2. `public.drain_bot_session_events` (service role): the worker drains a
--    bounded batch with `for update skip locked`, computes recipients at drain
--    time with the same predicates as the bot's read tools and the Inbox,
--    drops review and clarification events that are no longer current,
--    appends at most one notice per bot and event identity (a name-based
--    request id), and deletes the drained rows in the same transaction.
-- 3. Caps in one place (`internal.bot_session_event_limits`): 100 session
--    notices per bot in any rolling 24 hours (events past it are dropped, not
--    queued), 50 recipient bots per event, 100 events per drain call.
-- 4. `bots.last_read_sequence`, `public.mark_bot_read` (owner only, moves
--    forward only) and `public.my_bot_unread` (the caller's own default bot)
--    for the Wallie nav badge.
--
-- Lock order in the drain: one drain at a time (a transaction advisory lock);
-- the outbox rows (skip locked); then, per event, recipients are read with
-- plain reads, except that the review check share-locks live pipeline stage
-- rows (as propose_bot_session_action does before its bot lock); then the
-- recipient bot rows in id order. Session, job and run rows are never locked.
-- Every other bot writer holds at most one bot row and then a turn row, and
-- nothing that holds a bot row waits on a stage or session row, so no cycle
-- can form.

set lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Outbox
-- ---------------------------------------------------------------------------

create table internal.bot_session_events (
  id bigint generated always as identity primary key,
  event text not null check (event in ('review_ready', 'clarification_asked', 'run_failed', 'session_done')),
  workspace_id uuid not null,
  session_id uuid not null,
  -- review_ready: the artifact that entered review. clarification_asked: the question's artifact.
  artifact_id uuid,
  clarification_id uuid,
  -- run_failed from a job that ended in error; null when the budget was exhausted.
  job_id uuid,
  created_at timestamptz not null default clock_timestamp()
);

comment on table internal.bot_session_events is
  'Outbox of session events for bot notices. Written only by narrow triggers on sessions, agent_jobs and session_specification_clarifications; drained and deleted by drain_bot_session_events.';

alter table internal.bot_session_events enable row level security;
revoke all on table internal.bot_session_events from public, anon, authenticated, service_role;
revoke all on sequence internal.bot_session_events_id_seq from public, anon, authenticated, service_role;

-- The trigger functions only insert one outbox row. They are security definer
-- so a transition performed by any role (an RPC owner, the service role, a
-- member through RLS) records its event without a grant on the outbox.
create function internal.record_bot_session_event_for_session() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
begin
  insert into internal.bot_session_events (event, workspace_id, session_id, artifact_id)
  values (tg_argv[0], new.workspace_id, new.id,
    case when tg_argv[0] = 'review_ready' then new.current_artifact_id end);
  return null;
end;
$$;

create function internal.record_bot_session_event_for_job() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
begin
  insert into internal.bot_session_events (event, workspace_id, session_id, job_id)
  values ('run_failed', new.workspace_id, new.session_id, new.id);
  return null;
end;
$$;

create function internal.record_bot_session_event_for_clarification() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
begin
  insert into internal.bot_session_events (event, workspace_id, session_id, artifact_id, clarification_id)
  values ('clarification_asked', new.workspace_id, new.session_id, new.artifact_id, new.id);
  return null;
end;
$$;

revoke all on function internal.record_bot_session_event_for_session() from public, anon, authenticated, service_role;
revoke all on function internal.record_bot_session_event_for_job() from public, anon, authenticated, service_role;
revoke all on function internal.record_bot_session_event_for_clarification()
  from public, anon, authenticated, service_role;

-- A production session's current artifact starts awaiting review: the session
-- enters review, or the artifact in review changes.
create trigger bot_session_event_review_ready
  after update of phase_status, current_artifact_id on public.sessions
  for each row
  when (new.phase_status = 'awaiting_review' and new.current_artifact_id is not null
    and new.execution_purpose = 'production'
    and (old.phase_status is distinct from new.phase_status
      or old.current_artifact_id is distinct from new.current_artifact_id))
  execute function internal.record_bot_session_event_for_session('review_ready');

-- A production session reaches its final approved state.
create trigger bot_session_event_session_done
  after update of phase_status on public.sessions
  for each row
  when (new.phase_status = 'approved' and old.phase_status is distinct from new.phase_status
    and new.execution_purpose = 'production')
  execute function internal.record_bot_session_event_for_session('session_done');

-- A production session's execution budget is exhausted: no execution may
-- start or be enqueued for it any more.
create trigger bot_session_event_budget_exhausted
  after update of execution_exhausted_at on public.sessions
  for each row
  when (old.execution_exhausted_at is null and new.execution_exhausted_at is not null
    and new.execution_purpose = 'production')
  execute function internal.record_bot_session_event_for_session('run_failed');

-- A job ends in `error`: fail_session_job_attempt did not requeue it, so its
-- failure is not retried automatically (`error` is absorbing).
create trigger bot_session_event_job_failed
  after update of status on public.agent_jobs
  for each row
  when (new.status = 'error' and old.status is distinct from new.status)
  execute function internal.record_bot_session_event_for_job();

-- A clarification question is asked.
create trigger bot_session_event_clarification_asked
  after insert on public.session_specification_clarifications
  for each row
  when (new.status = 'pending')
  execute function internal.record_bot_session_event_for_clarification();

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- The caps, in one place. per_bot_rolling_day: session notices one bot may
-- receive in any rolling 24 hours; later events for that bot are dropped.
-- recipients_per_event: bots one event notifies at most (oldest bots first).
-- events_per_drain: the largest batch one drain call takes.
create function internal.bot_session_event_limits(
  out per_bot_rolling_day integer,
  out recipients_per_event integer,
  out events_per_drain integer
)
    language sql immutable
    set search_path to ''
    as $$
  select 100, 50, 100
$$;

revoke all on function internal.bot_session_event_limits() from public, anon, authenticated, service_role;

-- The request id of a session-event notice: SHA-256 of
-- "wallie.bot-session-event.v1:<lowercase bot id>:<event>:<identity>" laid
-- out as a version 8 UUID with the RFC 9562 variant, as internal.bot_step_uuid
-- does. One notice per bot, event kind and identity, however often it drains.
create function internal.bot_session_event_request_id(p_bot_id uuid, p_event text, p_identity text)
returns uuid
    language plpgsql immutable
    set search_path to ''
    as $$
declare
  hex text;
begin
  if p_bot_id is null or p_event is null or p_identity is null then
    raise exception 'A bot, event and identity are required.' using errcode = '22023';
  end if;
  hex := encode(sha256(convert_to('wallie.bot-session-event.v1:' || lower(p_bot_id::text) || ':' || p_event
    || ':' || p_identity, 'UTF8')), 'hex');
  return (substr(hex, 1, 8) || '-' || substr(hex, 9, 4) || '-8' || substr(hex, 14, 3) || '-'
    || to_hex(((strpos('0123456789abcdef', substr(hex, 17, 1)) - 1) & 3) | 8) || substr(hex, 18, 3) || '-'
    || substr(hex, 21, 12))::uuid;
end;
$$;

revoke all on function internal.bot_session_event_request_id(uuid, text, text)
  from public, anon, authenticated, service_role;

-- Appends one session-event notice to every recipient bot, at most once per
-- bot and identity. Recipients are the active bots of active human members
-- who can see the session (internal.member_can_access_factory, as the read
-- tools), and in addition:
--   reviewer: may review p_stage_id (internal.can_review_session_stage);
--   creator:  created the session (sessions.creator_member_id);
--   viewer:   nothing more (a pending clarification, as the Inbox shows it).
-- Recipients are read first (the review check share-locks live stage rows),
-- then the bot rows are locked in id order. Returns the notices appended.
create function internal.append_bot_session_notice(
  p_session public.sessions,
  p_recipients text,
  p_stage_id uuid,
  p_event text,
  p_identity text,
  p_body text,
  p_payload jsonb
) returns integer
    language plpgsql
    set search_path to ''
    as $$
declare
  limits record;
  recipient_ids uuid[];
  bot public.bots;
  notice_request_id uuid;
  recent integer;
  appended integer := 0;
begin
  if p_recipients is null or p_recipients not in ('reviewer', 'creator', 'viewer') then
    raise exception 'Unknown recipient rule.' using errcode = '22023';
  end if;
  select * into limits from internal.bot_session_event_limits();
  select coalesce(array_agg(candidate.id order by candidate.id), '{}') into recipient_ids
  from (
    select bot_row.id
    from public.bots bot_row
    join public.workspace_members member on member.id = bot_row.owner_member_id
      and member.workspace_id = bot_row.workspace_id and member.kind = 'human' and member.is_active
    where bot_row.workspace_id = p_session.workspace_id
      and bot_row.status = 'active'
      and (p_recipients <> 'creator' or member.id = p_session.creator_member_id)
      and internal.member_can_access_factory(p_session.workspace_id, p_session.factory_id, member.id)
      and (p_recipients <> 'reviewer'
        or internal.can_review_session_stage(p_session.id, p_session.workspace_id, p_stage_id, member))
    order by bot_row.created_at, bot_row.id
    limit limits.recipients_per_event
  ) candidate;

  for bot in
    select b.* from public.bots b where b.id = any(recipient_ids) order by b.id for no key update
  loop
    continue when bot.status <> 'active';
    notice_request_id := internal.bot_session_event_request_id(bot.id, p_event, p_identity);
    continue when exists (
      select 1 from public.bot_messages message
      where message.bot_id = bot.id and message.request_id = notice_request_id
    );
    select count(*) into recent from public.bot_messages message
    where message.bot_id = bot.id and message.author = 'system' and message.kind = 'notice'
      and message.payload->>'code' = 'session_event'
      and message.created_at > clock_timestamp() - interval '24 hours';
    continue when recent >= limits.per_bot_rolling_day;
    perform internal.append_bot_message(bot, null, notice_request_id, 'system', 'notice', p_body, p_payload);
    appended := appended + 1;
  end loop;
  return appended;
end;
$$;

revoke all on function internal.append_bot_session_notice(public.sessions, text, uuid, text, text, text, jsonb)
  from public, anon, authenticated, service_role;

-- Delivers one outbox event and returns the notices it appended. Benchmark
-- sessions, missing sessions and deleting workspaces notify nobody.
--   review_ready: the artifact must still be the session's live review target
--     (internal.factory_live_review_targets of an active factory, as the
--     Inbox). With pending clarifications on it, each becomes a
--     clarification_asked notice instead (the Inbox lists those, not a
--     review); otherwise its reviewers get one review_ready notice.
--   clarification_asked: the question must still be a live, pending target.
--   run_failed: the creator, once per failed run (identity: the run, else the
--     job). A budget exhaustion notifies only when the session's latest run
--     ended in error or was canceled and nothing is running.
--   session_done: the creator, while the session is still approved; one per
--     final approval receipt.
create function internal.deliver_bot_session_event(p_event internal.bot_session_events)
returns integer
    language plpgsql
    set search_path to ''
    as $$
declare
  target public.sessions;
  workspace_slug text;
  session_ref jsonb;
  label text;
  live record;
  stage_ref jsonb;
  stage_label text;
  job public.agent_jobs;
  run public.agent_runs;
  receipt public.session_stage_approval_receipts;
  failure_reason text;
  appended integer := 0;
begin
  select s.* into target from public.sessions s
  where (s.id, s.workspace_id) = (p_event.session_id, p_event.workspace_id);
  if not found or target.execution_purpose <> 'production' then return 0; end if;
  select w.slug into workspace_slug from public.workspaces w
  where w.id = target.workspace_id and w.deletion_requested_at is null;
  if not found then return 0; end if;

  session_ref := jsonb_build_object('id', target.id, 'number', target.number,
    'title', internal.bot_card_text(target.title, 200),
    'path', '/w/' || workspace_slug || '/sessions/' || target.number);
  label := '#' || target.number || ' "' || internal.bot_card_text(target.title, 120) || '"';

  if p_event.event in ('review_ready', 'clarification_asked') then
    for live in
      select t.artifact_id, t.artifact_version, t.stage_id, t.stage_slug, t.clarification_id
      from public.factories factory
      cross join lateral internal.factory_live_review_targets(target.workspace_id, factory.id) t
      where (factory.workspace_id, factory.id) = (target.workspace_id, target.factory_id)
        and factory.status = 'active'
        and (t.target_session).id = target.id
        and t.artifact_id = p_event.artifact_id
        and (p_event.event = 'review_ready' or t.clarification_id = p_event.clarification_id)
      order by t.clarification_id nulls first
    loop
      stage_label := null;
      select internal.bot_card_text(coalesce(nullif(btrim(stage.name), ''), live.stage_slug), 80) into stage_label
      from internal.session_execution_stages(target) stage where stage.id = live.stage_id;
      stage_label := coalesce(stage_label, internal.bot_card_text(live.stage_slug, 80));
      stage_ref := jsonb_build_object('id', live.stage_id, 'slug', left(live.stage_slug, 60), 'name', stage_label);
      if live.clarification_id is null then
        appended := appended + internal.append_bot_session_notice(target, 'reviewer', live.stage_id, 'review_ready',
          live.artifact_id::text || ':' || live.artifact_version,
          'The ' || stage_label || ' stage (version ' || live.artifact_version || ') of ' || label
            || ' is ready for review.',
          jsonb_build_object('code', 'session_event', 'event', 'review_ready', 'session', session_ref,
            'stage', stage_ref,
            'artifact', jsonb_build_object('id', live.artifact_id, 'version', live.artifact_version)));
      else
        appended := appended + internal.append_bot_session_notice(target, 'viewer', live.stage_id,
          'clarification_asked', live.clarification_id::text,
          'The ' || stage_label || ' stage (version ' || live.artifact_version || ') of ' || label
            || ' has a question waiting for an answer.',
          jsonb_build_object('code', 'session_event', 'event', 'clarification_asked', 'session', session_ref,
            'stage', stage_ref,
            'artifact', jsonb_build_object('id', live.artifact_id, 'version', live.artifact_version),
            'clarification_id', live.clarification_id));
      end if;
    end loop;
    return appended;
  end if;

  if p_event.event = 'run_failed' then
    if p_event.job_id is not null then
      select j.* into job from public.agent_jobs j
      where (j.id, j.session_id, j.workspace_id) = (p_event.job_id, target.id, target.workspace_id);
      if not found or job.status <> 'error' then return 0; end if;
      select r.* into run from public.agent_runs r
      where (r.agent_job_id, r.workspace_id) = (job.id, target.workspace_id)
      order by r.created_at desc, r.id desc limit 1;
    else
      if target.execution_exhausted_at is null then return 0; end if;
      select r.* into run from public.agent_runs r
      where (r.session_id, r.workspace_id) = (target.id, target.workspace_id)
      order by r.created_at desc, r.id desc limit 1;
      if run.id is null or run.status not in ('error', 'canceled') or exists (
        select 1 from public.agent_runs active
        where (active.session_id, active.workspace_id) = (target.id, target.workspace_id)
          and active.status in ('queued', 'started', 'running')
      ) then
        return 0;
      end if;
    end if;
    failure_reason := case when target.execution_exhausted_at is not null then 'budget_exhausted' else 'run_error' end;
    stage_label := nullif(internal.bot_card_text(coalesce(run.stage_name, job.stage_name), 80), '');
    return internal.append_bot_session_notice(target, 'creator', null, 'run_failed',
      coalesce('run:' || run.id::text, 'job:' || job.id::text),
      case when failure_reason = 'budget_exhausted' then
        label || ' stopped: its execution budget is exhausted, so nothing is retried automatically.'
      else
        'The ' || coalesce(stage_label || ' ', '') || 'run of ' || label
          || ' failed and will not be retried automatically.'
      end,
      jsonb_strip_nulls(jsonb_build_object('code', 'session_event', 'event', 'run_failed', 'session', session_ref,
        'reason', failure_reason, 'run_id', run.id, 'job_id', job.id,
        'exhaustion_code', target.execution_exhaustion_code,
        'stage', case when stage_label is not null then jsonb_build_object(
          'slug', left(coalesce(run.stage_slug, job.stage_slug), 60), 'name', stage_label) end)));
  end if;

  -- session_done
  if target.phase_status <> 'approved' then return 0; end if;
  select r.* into receipt from public.session_stage_approval_receipts r
  where (r.session_id, r.workspace_id) = (target.id, target.workspace_id)
  order by r.approval_number desc limit 1;
  return internal.append_bot_session_notice(target, 'creator', null, 'session_done',
    coalesce('approval:' || receipt.id::text, 'session:' || target.id::text),
    label || ' was approved at its last stage and is done.',
    jsonb_strip_nulls(jsonb_build_object('code', 'session_event', 'event', 'session_done', 'session', session_ref,
      'approval_receipt_id', receipt.id)));
end;
$$;

revoke all on function internal.deliver_bot_session_event(internal.bot_session_events)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Worker RPC (service role only)
-- ---------------------------------------------------------------------------

-- Drains up to p_limit (at most 100) outbox events, oldest first, and deletes
-- them in the same transaction. Returns {events, notices, failed, has_more},
-- or {busy: true} while another drain holds the drain lock. An event whose
-- delivery raises is dropped and counted in `failed`, so one bad row cannot
-- block the queue; a lock timeout or deadlock instead ends the batch and
-- leaves that event for the next drain. The function sets its own lock
-- timeout, so a held bot row defers the event whatever the caller's setting.
create function public.drain_bot_session_events(p_limit integer default 25)
returns jsonb
    language plpgsql security definer
    set search_path to ''
    set lock_timeout to '2s'
    as $$
declare
  batch_limit integer;
  ev internal.bot_session_events;
  drained bigint[] := '{}';
  notices integer := 0;
  failed integer := 0;
  deferred boolean := false;
begin
  select least(greatest(coalesce(p_limit, 25), 1), limits.events_per_drain) into batch_limit
  from internal.bot_session_event_limits() limits;
  if not pg_try_advisory_xact_lock(hashtextextended('wallie.drain_bot_session_events', 0)) then
    return jsonb_build_object('events', 0, 'notices', 0, 'failed', 0, 'has_more', false, 'busy', true);
  end if;

  for ev in
    select e.* from internal.bot_session_events e order by e.id limit batch_limit for update skip locked
  loop
    begin
      notices := notices + internal.deliver_bot_session_event(ev);
    exception
      when lock_not_available or deadlock_detected then
        deferred := true;
        exit;
      when others then
        failed := failed + 1;
    end;
    drained := drained || ev.id;
  end loop;

  delete from internal.bot_session_events e where e.id = any(drained);
  return jsonb_build_object('events', cardinality(drained), 'notices', notices, 'failed', failed,
    'has_more', deferred or cardinality(drained) >= batch_limit);
end;
$$;

revoke all on function public.drain_bot_session_events(integer) from public, anon, authenticated, service_role;
grant execute on function public.drain_bot_session_events(integer) to service_role;

-- ---------------------------------------------------------------------------
-- Unread
-- ---------------------------------------------------------------------------

-- The highest message sequence the owner has seen. Moves forward only and
-- never past last_message_sequence (mark_bot_read clamps it).
alter table public.bots
  add column last_read_sequence integer not null default 0 check (last_read_sequence >= 0);

comment on column public.bots.last_read_sequence is
  'The highest message sequence the owner has seen in the chat. Moved forward only, by mark_bot_read.';

-- Existing conversations start read, so the new badge does not count history.
update public.bots set last_read_sequence = last_message_sequence
where last_read_sequence < last_message_sequence;

-- What counts as unread after a sequence: what the owner did not write and
-- has not seen. Final answers and failure notices (payload.final), cards, and
-- session-event notices; never tool steps, card resolutions or the owner's
-- own messages. Counted up to 100; the UI shows 99+ past 99. Keep in step
-- with botMessageCountsAsUnread in src/features/bots/bot-unread.ts.
create function internal.bot_unread_count(p_bot_id uuid, p_after_sequence integer)
returns integer
    language sql stable
    set search_path to ''
    as $$
  select count(*)::integer from (
    select 1 from public.bot_messages message
    where message.bot_id = p_bot_id and message.sequence > p_after_sequence
      and message.author <> 'user'
      and (message.kind = 'card'
        or (message.kind in ('message', 'notice') and message.payload->'final' = 'true'::jsonb)
        or (message.kind = 'notice' and message.payload->>'code' = 'session_event'))
    limit 100
  ) unread
$$;

revoke all on function internal.bot_unread_count(uuid, integer) from public, anon, authenticated, service_role;

-- Marks the caller's bot read up to p_sequence (clamped to its latest message)
-- and returns {last_read_sequence, unread}. Never moves backwards. Owner only
-- (42501 otherwise), authorized before any lock like post_bot_message. Also
-- allowed on an archived bot: reading its history is still reading.
create function public.mark_bot_read(p_bot_id uuid, p_sequence integer)
returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  bot public.bots;
begin
  if auth.uid() is null or p_bot_id is null then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  if p_sequence is null or p_sequence < 0 then
    raise exception 'A non-negative sequence is required.' using errcode = '22023';
  end if;
  select b.* into bot from public.bots b where b.id = p_bot_id;
  if not found then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  perform 1 from public.workspace_members member
  where member.id = bot.owner_member_id and member.workspace_id = bot.workspace_id
    and member.user_id = auth.uid() and member.kind = 'human' and member.is_active
  for share;
  if not found then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  update public.bots b set last_read_sequence = least(p_sequence, b.last_message_sequence)
  where b.id = p_bot_id and b.last_read_sequence < least(p_sequence, b.last_message_sequence)
  returning b.* into bot;
  if not found then
    select b.* into strict bot from public.bots b where b.id = p_bot_id;
  end if;
  return jsonb_build_object('last_read_sequence', bot.last_read_sequence,
    'unread', internal.bot_unread_count(bot.id, bot.last_read_sequence));
end;
$$;

revoke all on function public.mark_bot_read(uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.mark_bot_read(uuid, integer) to authenticated;

-- The caller's default bot in the workspace with its unread count, or no row
-- when the caller has none yet or is not an active human member. The same
-- check as internal.can_access_bot.
create function public.my_bot_unread(p_workspace_id uuid)
returns table (bot_id uuid, last_read_sequence integer, unread integer)
    language plpgsql stable security definer
    set search_path to ''
    as $$
begin
  if auth.uid() is null or p_workspace_id is null then return; end if;
  return query
  select bot.id, bot.last_read_sequence, internal.bot_unread_count(bot.id, bot.last_read_sequence)
  from public.bots bot
  join public.workspace_members member on member.id = bot.owner_member_id
    and member.workspace_id = bot.workspace_id
  where bot.workspace_id = p_workspace_id and bot.is_default
    and member.user_id = auth.uid() and member.kind = 'human' and member.is_active;
end;
$$;

revoke all on function public.my_bot_unread(uuid) from public, anon, authenticated, service_role;
grant execute on function public.my_bot_unread(uuid) to authenticated;
