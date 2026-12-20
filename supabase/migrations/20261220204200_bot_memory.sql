-- Migration: bot memory
--
-- Notes a bot keeps for its owner (docs/architecture/bots.md, "Memory"). When
-- the member asks the bot to remember something, the turn saves a short note;
-- every later turn sees the notes, and the owner can see and delete them.
--
-- 1. `public.bot_notes`: one short note per row, private to the bot's owner
--    like the rest of the bot (`internal.can_access_bot`). Written only
--    through the RPCs below; deleted with the bot.
-- 2. Bounds, the one place they live (`internal.bot_note_limits()`, mirrored
--    by `BOT_NOTE_LIMITS` in src/lib/bots/contracts.ts): a note is at most 300
--    code points on one line, with the drafted-text rules of
--    `internal.bot_card_input_problem`; at most 30 notes per bot; at most 3
--    saves per turn.
-- 3. `public.save_bot_note` and `public.forget_bot_note` (service role, lease
--    fenced like `propose_bot_session_action`): only on a turn that answers a
--    member message, idempotent per step. Each writes the note change and a
--    thread notice in one transaction, so every save and forget is visible.
-- 4. `public.delete_bot_note` (authenticated, owner only): the Forget control
--    in the thread and the Memory section in Settings. Also appends a notice,
--    and is safe to repeat.
-- 5. `public.begin_bot_turn` returns the notes, so the turn sees them.

set lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------

-- Characters per note (code points), notes per bot, saves per turn.
create function internal.bot_note_limits(
  out max_chars integer,
  out per_bot integer,
  out saves_per_turn integer
)
    language sql immutable
    set search_path to ''
    as $$
  select 300, 30, 3
$$;

revoke all on function internal.bot_note_limits() from public, anon, authenticated, service_role;

-- Why a text cannot be a note, or null when it can: the drafted-text rules of
-- the card texts (empty, too_long, untrimmed, control_characters,
-- invisible_characters), on one line.
create function internal.bot_note_problem(p_text text)
returns text
    language sql immutable
    set search_path to ''
    as $$
  select internal.bot_card_input_problem(p_text, (select l.max_chars from internal.bot_note_limits() l), true)
$$;

revoke all on function internal.bot_note_problem(text) from public, anon, authenticated, service_role;

-- What makes two notes the same note: case, runs of whitespace and trailing
-- full stops do not count.
create function internal.bot_note_key(p_text text)
returns text
    language sql immutable
    set search_path to ''
    as $$
  select regexp_replace(lower(regexp_replace(btrim(p_text), '[[:space:]]+', ' ', 'g')), '[.]+$', '')
$$;

revoke all on function internal.bot_note_key(text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------

create table public.bot_notes (
  id uuid not null default gen_random_uuid() primary key,
  bot_id uuid not null,
  workspace_id uuid not null,
  body text not null constraint bot_notes_body_check check (internal.bot_note_problem(body) is null),
  created_at timestamptz not null default clock_timestamp(),
  unique (id, bot_id),
  foreign key (bot_id, workspace_id) references public.bots(id, workspace_id) on delete cascade
);

comment on table public.bot_notes is
  'Notes a bot keeps for its owner. Private to the bot''s owner. Written only through save_bot_note, forget_bot_note and delete_bot_note, each of which also appends a thread notice.';

create unique index bot_notes_one_per_key on public.bot_notes (bot_id, internal.bot_note_key(body));
create index bot_notes_bot_created_idx on public.bot_notes (bot_id, created_at desc, id desc);

alter table public.bot_notes enable row level security;
revoke all on table public.bot_notes from public, anon, authenticated, service_role;
grant select on table public.bot_notes to authenticated, service_role;

create policy bot_notes_owner_read on public.bot_notes
  for select to authenticated using (internal.can_access_bot(bot_id));

-- The notes of a bot as the turn reads them, oldest first: {id, note, saved_at}.
create function internal.bot_note_list(p_bot_id uuid)
returns jsonb
    language sql stable
    set search_path to ''
    as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', listed.id, 'note', listed.body, 'saved_at', listed.created_at)
    order by listed.created_at, listed.id), '[]'::jsonb)
  from (
    select note.* from public.bot_notes note
    where note.bot_id = p_bot_id
    order by note.created_at, note.id
    limit (select l.per_bot from internal.bot_note_limits() l)
  ) listed
$$;

revoke all on function internal.bot_note_list(uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- begin_bot_turn: adds notes
-- ---------------------------------------------------------------------------

-- Unchanged from 20261220204100_bot_settings.sql except for `notes`, the
-- bot's notes oldest first ({id, note, saved_at}). The runner puts them in
-- the system message as untrusted data.
create or replace function public.begin_bot_turn(p_turn_id uuid, p_attempt_id uuid, p_lease_id uuid)
returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  owner public.workspace_members;
  bot public.bots;
  turn public.bot_turns;
  workspace public.workspaces;
  cipher text;
  factory_list jsonb;
begin
  begin
    owner := internal.bot_turn_owner(p_turn_id, p_attempt_id, p_lease_id);
  exception
    when sqlstate 'PT409' then return null;
    when insufficient_privilege then
      -- Heartbeat cancels the turn as authorization_revoked under the lease.
      perform public.heartbeat_bot_turn(p_turn_id, p_attempt_id, p_lease_id);
      return null;
  end;
  select t.* into strict turn from public.bot_turns t where t.id = p_turn_id;
  select b.* into strict bot from public.bots b where b.id = turn.bot_id;
  select w.* into strict workspace from public.workspaces w where w.id = bot.workspace_id;
  select secret.encrypted_value into cipher from public.workspace_secrets secret
  where (secret.workspace_id, secret.key) = (bot.workspace_id, 'OPENROUTER_API_KEY');

  select coalesce(jsonb_agg(jsonb_build_object(
      'slug', listed.slug, 'name', listed.name, 'status', listed.status
    ) order by listed.is_default desc, listed.name, listed.id), '[]'::jsonb)
  into factory_list
  from (
    select f.* from public.factories f
    where f.workspace_id = bot.workspace_id
      and internal.member_can_access_factory(f.workspace_id, f.id, owner.id)
    order by f.is_default desc, f.name, f.id
    limit 50
  ) listed;

  return jsonb_build_object(
    'bot_id', bot.id,
    'bot_name', bot.name,
    'instructions_md', bot.instructions_md,
    'workspace_id', workspace.id,
    'workspace_slug', workspace.slug,
    'workspace_name', workspace.name,
    'owner_member_id', owner.id,
    'owner_name', coalesce(nullif(btrim(owner.full_name), ''), nullif(btrim(owner.username), '')),
    'owner_role', owner.role,
    'factories', factory_list,
    'encrypted_openrouter_api_key', cipher,
    'lease_expires_at', turn.lease_expires_at,
    'deadline_at', turn.deadline_at,
    'writes_allowed', internal.bot_turn_has_member_message(turn.id),
    'member_message_sequence', internal.bot_turn_member_message_sequence(turn.id),
    'notes', internal.bot_note_list(bot.id)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Worker RPCs (service role only)
-- ---------------------------------------------------------------------------

-- Saves a note the member asked the bot to keep, and appends the thread
-- notice that shows it (author system, kind notice, this turn, request id
-- p_message_request_id = the step's message id): payload {code:
-- 'memory_saved', note_id, note, step}. Returns {status: 'saved', replayed?,
-- note: {id, note}} or {status: 'refused', code, reason?, limit?, note_id?}.
--
-- Fenced like propose_bot_session_action: PT409 when the lease is lost, 42501
-- when the owner lost access, 22023 for a request id that is not the step's.
-- A message already stored under the request id is a replay: the same note
-- text returns the stored outcome (even if the owner deleted the note since);
-- anything else is P0005. Refusals, in order, write nothing:
--   not_allowed_on_this_turn  the turn answers no member message
--   invalid_arguments         reason note_<problem>, limit for too_long
--   duplicate                 the same note exists (note_id names it)
--   limit_reached             reason per_turn: this turn saved its maximum
--   memory_full               the bot has its maximum number of notes
-- Lock order: the bot row, then the turn row, as the other bot RPCs.
create function public.save_bot_note(
  p_turn_id uuid,
  p_attempt_id uuid,
  p_lease_id uuid,
  p_step integer,
  p_message_request_id uuid,
  p_note text
) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  owner public.workspace_members;
  turn public.bot_turns;
  bot public.bots;
  prior public.bot_messages;
  existing public.bot_notes;
  saved public.bot_notes;
  limits record;
  problem text;
  turn_saves integer;
  note_count integer;
begin
  owner := internal.bot_turn_owner(p_turn_id, p_attempt_id, p_lease_id);
  if p_step is null or p_step < 0 or p_note is null then
    raise exception 'A non-negative step and a note are required.' using errcode = '22023';
  end if;
  if p_message_request_id is distinct from internal.bot_step_uuid('wallie.bot-turn-message.v1', p_turn_id, p_step) then
    raise exception 'The message request id does not belong to this turn and step.' using errcode = '22023';
  end if;
  select t.* into strict turn from public.bot_turns t where t.id = p_turn_id;

  -- A note this step already saved: return it unchanged.
  select message.* into prior from public.bot_messages message
  where message.bot_id = turn.bot_id and message.request_id = p_message_request_id;
  if found then
    if prior.kind <> 'notice' or prior.turn_id is distinct from p_turn_id
      or prior.payload->>'code' is distinct from 'memory_saved'
      or prior.payload->>'note' is distinct from p_note then
      raise exception 'This message request id was already used for different input.' using errcode = 'P0005';
    end if;
    return jsonb_build_object('status', 'saved', 'replayed', true,
      'note', jsonb_build_object('id', prior.payload->>'note_id', 'note', prior.payload->>'note'));
  end if;

  if not internal.bot_turn_has_member_message(p_turn_id) then
    return jsonb_build_object('status', 'refused', 'code', 'not_allowed_on_this_turn');
  end if;
  select l.* into limits from internal.bot_note_limits() l;
  problem := internal.bot_note_problem(p_note);
  if problem is not null then
    return jsonb_build_object('status', 'refused', 'code', 'invalid_arguments', 'reason', 'note_' || problem)
      || case when problem = 'too_long' then jsonb_build_object('limit', limits.max_chars) else '{}'::jsonb end;
  end if;

  -- Bot row, then turn row; the lease is checked again under the locks.
  select b.* into strict bot from public.bots b where b.id = turn.bot_id for no key update;
  perform 1 from public.bot_turns t
  where (t.id, t.attempt_id, t.lease_id) = (p_turn_id, p_attempt_id, p_lease_id)
    and t.status = 'running' and t.lease_expires_at > clock_timestamp()
  for share;
  if not found then
    raise exception 'Bot turn lease is no longer held.' using errcode = 'PT409';
  end if;
  if exists (select 1 from public.bot_messages message
    where message.bot_id = bot.id and message.request_id = p_message_request_id) then
    raise exception 'This message request id was already used for different input.' using errcode = 'P0005';
  end if;

  select note.* into existing from public.bot_notes note
  where note.bot_id = bot.id and internal.bot_note_key(note.body) = internal.bot_note_key(p_note);
  if found then
    return jsonb_build_object('status', 'refused', 'code', 'duplicate', 'note_id', existing.id);
  end if;
  select count(*) into turn_saves from public.bot_messages message
  where message.bot_id = bot.id and message.turn_id = p_turn_id and message.kind = 'notice'
    and message.payload->>'code' = 'memory_saved';
  if turn_saves >= limits.saves_per_turn then
    return jsonb_build_object('status', 'refused', 'code', 'limit_reached', 'reason', 'per_turn',
      'limit', limits.saves_per_turn);
  end if;
  select count(*) into note_count from public.bot_notes note where note.bot_id = bot.id;
  if note_count >= limits.per_bot then
    return jsonb_build_object('status', 'refused', 'code', 'memory_full', 'limit', limits.per_bot);
  end if;

  insert into public.bot_notes (bot_id, workspace_id, body)
  values (bot.id, bot.workspace_id, p_note)
  returning * into saved;
  perform internal.append_bot_message(bot, p_turn_id, p_message_request_id, 'system', 'notice',
    'Saved to memory: ' || saved.body,
    jsonb_build_object('code', 'memory_saved', 'note_id', saved.id, 'note', saved.body, 'step', p_step));
  return jsonb_build_object('status', 'saved', 'note', jsonb_build_object('id', saved.id, 'note', saved.body));
end;
$$;

revoke all on function public.save_bot_note(uuid, uuid, uuid, integer, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.save_bot_note(uuid, uuid, uuid, integer, uuid, text) to service_role;

-- Forgets one of the bot's notes at the member's request, and appends the
-- thread notice that shows it: payload {code: 'memory_forgotten', note_id,
-- note (the text as it was), by: 'wallie', step}. Returns {status:
-- 'forgotten', replayed?, note: {id, note}} or {status: 'refused', code}:
-- not_allowed_on_this_turn, or not_found when the bot has no such note (it
-- was forgotten already, or never existed). Fence, replay and lock order as
-- save_bot_note; the note row is locked after the turn row.
create function public.forget_bot_note(
  p_turn_id uuid,
  p_attempt_id uuid,
  p_lease_id uuid,
  p_step integer,
  p_message_request_id uuid,
  p_note_id uuid
) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  owner public.workspace_members;
  turn public.bot_turns;
  bot public.bots;
  prior public.bot_messages;
  target public.bot_notes;
begin
  owner := internal.bot_turn_owner(p_turn_id, p_attempt_id, p_lease_id);
  if p_step is null or p_step < 0 or p_note_id is null then
    raise exception 'A non-negative step and a note id are required.' using errcode = '22023';
  end if;
  if p_message_request_id is distinct from internal.bot_step_uuid('wallie.bot-turn-message.v1', p_turn_id, p_step) then
    raise exception 'The message request id does not belong to this turn and step.' using errcode = '22023';
  end if;
  select t.* into strict turn from public.bot_turns t where t.id = p_turn_id;

  select message.* into prior from public.bot_messages message
  where message.bot_id = turn.bot_id and message.request_id = p_message_request_id;
  if found then
    if prior.kind <> 'notice' or prior.turn_id is distinct from p_turn_id
      or prior.payload->>'code' is distinct from 'memory_forgotten'
      or prior.payload->>'note_id' is distinct from p_note_id::text then
      raise exception 'This message request id was already used for different input.' using errcode = 'P0005';
    end if;
    return jsonb_build_object('status', 'forgotten', 'replayed', true,
      'note', jsonb_build_object('id', prior.payload->>'note_id', 'note', prior.payload->>'note'));
  end if;

  if not internal.bot_turn_has_member_message(p_turn_id) then
    return jsonb_build_object('status', 'refused', 'code', 'not_allowed_on_this_turn');
  end if;

  select b.* into strict bot from public.bots b where b.id = turn.bot_id for no key update;
  perform 1 from public.bot_turns t
  where (t.id, t.attempt_id, t.lease_id) = (p_turn_id, p_attempt_id, p_lease_id)
    and t.status = 'running' and t.lease_expires_at > clock_timestamp()
  for share;
  if not found then
    raise exception 'Bot turn lease is no longer held.' using errcode = 'PT409';
  end if;
  if exists (select 1 from public.bot_messages message
    where message.bot_id = bot.id and message.request_id = p_message_request_id) then
    raise exception 'This message request id was already used for different input.' using errcode = 'P0005';
  end if;

  select note.* into target from public.bot_notes note
  where note.id = p_note_id and note.bot_id = bot.id
  for update;
  if not found then
    return jsonb_build_object('status', 'refused', 'code', 'not_found');
  end if;
  delete from public.bot_notes note where note.id = target.id;
  perform internal.append_bot_message(bot, p_turn_id, p_message_request_id, 'system', 'notice',
    'Forgot: ' || target.body,
    jsonb_build_object('code', 'memory_forgotten', 'note_id', target.id, 'note', target.body, 'by', 'wallie',
      'step', p_step));
  return jsonb_build_object('status', 'forgotten', 'note', jsonb_build_object('id', target.id, 'note', target.body));
end;
$$;

revoke all on function public.forget_bot_note(uuid, uuid, uuid, integer, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.forget_bot_note(uuid, uuid, uuid, integer, uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Authenticated RPC: the owner deletes a note
-- ---------------------------------------------------------------------------

-- Deletes one of the caller's bot's notes and appends the thread notice that
-- shows it (author system, kind notice, no turn): payload {code:
-- 'memory_forgotten', note_id, note, by: 'member'}. Returns {status:
-- 'forgotten', replayed, message: <the notice row>} or {status: 'not_found'}
-- when the bot has no such note and no earlier call deleted it (Wallie forgot
-- it, or it never existed).
--
-- Owner only (42501), authorized before any lock like post_bot_message. Safe
-- to repeat: the notice's request id derives from the note id, so a repeat
-- after the note is gone returns the stored notice with replayed true. Allowed
-- on an archived bot and in a deleting workspace: removing what the bot keeps
-- about its owner adds no work. Lock order: the owner's member row (share),
-- the bot row, then the note row.
create function public.delete_bot_note(p_bot_id uuid, p_note_id uuid)
returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  bot public.bots;
  target public.bot_notes;
  prior public.bot_messages;
  notice public.bot_messages;
  notice_request_id uuid;
begin
  if auth.uid() is null or p_bot_id is null then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  if p_note_id is null then
    raise exception 'A note id is required.' using errcode = '22023';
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
  select b.* into strict bot from public.bots b where b.id = p_bot_id for no key update;

  notice_request_id := internal.bot_step_uuid('wallie.bot-note-delete.v1', p_note_id, 0);
  select note.* into target from public.bot_notes note
  where note.id = p_note_id and note.bot_id = bot.id
  for update;
  if not found then
    select message.* into prior from public.bot_messages message
    where message.bot_id = bot.id and message.request_id = notice_request_id;
    if found then
      return jsonb_build_object('status', 'forgotten', 'replayed', true, 'message', to_jsonb(prior));
    end if;
    return jsonb_build_object('status', 'not_found');
  end if;

  delete from public.bot_notes note where note.id = target.id;
  notice := internal.append_bot_message(bot, null, notice_request_id, 'system', 'notice',
    'Forgot: ' || target.body,
    jsonb_build_object('code', 'memory_forgotten', 'note_id', target.id, 'note', target.body, 'by', 'member'));
  return jsonb_build_object('status', 'forgotten', 'replayed', false, 'message', to_jsonb(notice));
end;
$$;

revoke all on function public.delete_bot_note(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.delete_bot_note(uuid, uuid) to authenticated;
