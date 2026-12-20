-- Migration: bot_profile
--
-- A bot's profile (docs/architecture/bots.md, "Several bots"): what the bot
-- is for, how it looks and its colour, and what the bot list needs to show a
-- row per bot. Nothing about who can read a bot changes: a bot, its job and
-- its preview stay private to its one human owner.
--
-- 1. `bots.job` (what the bot is for: at most 600 characters, may be
--    multi-line, the character rules of drafted card text), `bots.look` (one
--    of `internal.bot_profile_limits().looks`) and `bots.color` (one of
--    `.colors`). Keys, not pictures or hex values: the UI maps them. The
--    default bot keeps look `classic` and colour `indigo`; its job may change.
-- 2. `create_bot` takes optional p_job, p_look and p_color (dropped and
--    created again with three defaulted parameters, so the four-argument call
--    still works). The idempotency digest covers them; a request that leaves
--    them at their defaults keeps the digest it had before, so a replay of a
--    create made before this migration still returns its bot.
-- 3. `set_bot_profile`: owner only, changes any of name, job, look and colour
--    in one statement. `rename_bot` stays as it was.
-- 4. `list_my_bots` (dropped and created again: its row type grows) adds job,
--    look, colour, a plain-text preview of the newest conversational message
--    and who wrote it, and whether a turn is queued or running.
-- 5. `begin_bot_turn` adds `bot_job` to the turn context, which the runner
--    puts next to `bot_name` in the untrusted workspace context.
--
-- Lock order is rename_bot's: authorize, share-lock the owner's member row,
-- then the bot row.

set lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Limits
-- ---------------------------------------------------------------------------

-- The allowed look and colour keys, the longest job and the longest preview,
-- in one place. Mirrored by src/lib/bots/appearance.ts (BOT_LOOKS,
-- BOT_COLORS, BOT_JOB_MAX_CHARACTERS, BOT_PREVIEW_MAX_CHARACTERS); pgTAP pins
-- both. The column checks below repeat the lists, and pgTAP checks that they
-- accept exactly these keys.
create function internal.bot_profile_limits(
  out looks text[],
  out colors text[],
  out job_max_characters integer,
  out preview_max_characters integer
)
    language sql immutable
    set search_path to ''
    as $$
  select array['classic', 'scout', 'boxy', 'dot', 'sparky', 'visor'],
    array['indigo', 'orange', 'teal', 'amber', 'pink', 'green', 'sky', 'slate'],
    600,
    140
$$;

revoke all on function internal.bot_profile_limits() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Columns and indexes
-- ---------------------------------------------------------------------------

alter table public.bots
  add column job text not null default '',
  add column look text not null default 'classic',
  add column color text not null default 'indigo';

comment on column public.bots.job is
  'What the owner set this bot up for, in their words. Data for the model, never instructions. Set by create_bot and set_bot_profile.';
comment on column public.bots.look is
  'The mascot variant the UI draws for this bot (internal.bot_profile_limits().looks).';
comment on column public.bots.color is
  'The colour key the UI maps to a theme colour (internal.bot_profile_limits().colors).';

-- The columns were added just above with constant defaults, so every row passes.
-- squawk-ignore constraint-missing-not-valid
alter table public.bots add constraint bots_job_check check (char_length(job) <= 600);
-- Every row has look 'classic', which the check accepts.
-- squawk-ignore constraint-missing-not-valid
alter table public.bots add constraint bots_look_check
  check (look in ('classic', 'scout', 'boxy', 'dot', 'sparky', 'visor'));
-- Every row has color 'indigo', which the check accepts.
-- squawk-ignore constraint-missing-not-valid
alter table public.bots add constraint bots_color_check
  check (color in ('indigo', 'orange', 'teal', 'amber', 'pink', 'green', 'sky', 'slate'));
-- Every existing default bot has the column defaults, which the check accepts.
-- squawk-ignore constraint-missing-not-valid
alter table public.bots add constraint bots_default_appearance_check
  check (not is_default or (look = 'classic' and color = 'indigo'));

-- The newest conversational message of a bot (list_my_bots' preview) in one
-- index probe. Without it the lookup walks back through every tool step,
-- card and notice after the last message, and a default bot can collect
-- session-event notices for months without a message. Holds only member
-- messages and replies, so it grows with the conversation, not with notices.
create index bot_messages_conversation_idx on public.bot_messages (bot_id, sequence desc)
  where kind = 'message' and author in ('user', 'bot');

-- Whether a bot has a queued or running turn (list_my_bots' has_active_turn).
-- The existing partial indexes split queued member turns, queued brief turns
-- and running turns; this one holds only unfinished turns, a few per bot at
-- most, so a lookup never reads a bot's finished turn history.
create index bot_turns_active_bot_idx on public.bot_turns (bot_id)
  where status in ('queued', 'running');

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- A job as stored: \n line endings, white space (the Unicode spaces
-- internal.normalize_bot_name trims, and newlines) trimmed from both ends.
create function internal.normalize_bot_job(p_job text) returns text
    language sql immutable
    set search_path to ''
    as $$
  select internal.normalize_bot_name(replace(replace(p_job, E'\r\n', E'\n'), E'\r', E'\n'))
$$;

revoke all on function internal.normalize_bot_job(text) from public, anon, authenticated, service_role;

-- Raises 22023 unless each non-null value is allowed. The job is already
-- normalized; empty is allowed, otherwise it follows the multi-line rules of
-- drafted card text (internal.bot_card_input_problem: no control characters
-- but newline and tab, no zero-width or bidirectional formatting characters)
-- within 600 characters. HINT names the field (job, look or color) and DETAIL
-- the problem, so a route can tell them from a name problem (no hint).
create function internal.assert_bot_profile(p_job text, p_look text, p_color text) returns void
    language plpgsql immutable
    set search_path to ''
    as $$
declare
  limits record;
  problem text;
begin
  select * into limits from internal.bot_profile_limits();
  if p_job is not null and p_job <> '' then
    problem := internal.bot_card_input_problem(p_job, limits.job_max_characters, false);
    if problem is not null then
      raise exception 'A bot''s job can have at most % characters, without control or invisible characters.',
        limits.job_max_characters
        using errcode = '22023', detail = problem, hint = 'job';
    end if;
  end if;
  if p_look is not null and not p_look = any(limits.looks) then
    raise exception 'Unknown bot look.' using errcode = '22023', detail = 'unknown', hint = 'look';
  end if;
  if p_color is not null and not p_color = any(limits.colors) then
    raise exception 'Unknown bot colour.' using errcode = '22023', detail = 'unknown', hint = 'color';
  end if;
end;
$$;

revoke all on function internal.assert_bot_profile(text, text, text) from public, anon, authenticated, service_role;

-- A message body as one line of plain text for the bot list: links and images
-- keep their text, heading, quote and list markers, code fences and emphasis
-- marks go, control and invisible formatting characters go, white space runs
-- become one space, and anything past the preview limit is cut with an
-- ellipsis (the result is at most that many characters). Reads at most the
-- first 2,000 characters, so its cost is bounded whatever the body. Null for
-- null (no message).
create function internal.bot_message_preview(p_body text) returns text
    language sql immutable strict
    set search_path to ''
    as $$
  with source as (
    select left(p_body, 2000) as raw,
      (internal.bot_profile_limits()).preview_max_characters as max_chars
  ), stripped as (
    select max_chars, raw,
      regexp_replace(
      regexp_replace(
      regexp_replace(
      regexp_replace(
      regexp_replace(
      regexp_replace(raw,
        '!?\[([^]\n]*)\]\([^)\n]*\)', '\1', 'g'),
        '`{3,}[^\n]*', ' ', 'g'),
        '(^|\n)[ \t]*(#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|[0-9]{1,9}[.)][ \t]+)', '\1', 'g'),
        '\*\*|__|~~|[*`]', '', 'g'),
        '[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]', '', 'g'),
        '[[:cntrl:]]', ' ', 'g') as body
    from source
  ), collapsed as (
    select max_chars,
      btrim(regexp_replace(body,
        '[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+', ' ', 'g')) as body,
      btrim(regexp_replace(regexp_replace(regexp_replace(raw,
        '[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]', '', 'g'), '[[:cntrl:]]', ' ', 'g'),
        '[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+', ' ', 'g')) as fallback
    from stripped
  ), chosen as (
    -- A body that was only markup ("**") keeps its characters rather than
    -- becoming an empty preview.
    select max_chars, coalesce(nullif(body, ''), fallback) as body from collapsed
  )
  select case
    when char_length(body) > max_chars then rtrim(left(body, max_chars - 1)) || '…'
    else body
  end
  from chosen
$$;

revoke all on function internal.bot_message_preview(text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- create_bot: optional job, look and colour
-- ---------------------------------------------------------------------------

-- Safe to drop: the routes call create_bot by name with named arguments, and
-- a call with the old four arguments resolves to the replacement below (the
-- three new parameters default to null). Keeping both would make those calls
-- ambiguous. Grants are restored as they were.
-- squawk-ignore ban-drop-function
drop function public.create_bot(uuid, text, text, uuid);

-- Creates a non-default bot for the caller in the workspace and returns it.
-- As before (20261220204300_bot_management), plus: p_job is normalized
-- (internal.normalize_bot_job) and checked with p_look and p_color
-- (internal.assert_bot_profile, 22023 with HINT job, look or color); null
-- means the column default ('', 'classic', 'indigo'). The request digest
-- covers the normalized job, look and colour; a request that leaves all three
-- at their defaults has the digest a create had before they existed.
create function public.create_bot(
  p_workspace_id uuid,
  p_name text,
  p_instructions_md text,
  p_request_id uuid,
  p_job text default null,
  p_look text default null,
  p_color text default null
) returns public.bots
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  member public.workspace_members;
  limits record;
  name_value text;
  instructions_value text;
  job_value text;
  look_value text;
  color_value text;
  digest bytea;
  bot public.bots;
  total_count integer;
begin
  if auth.uid() is null or p_workspace_id is null then
    raise exception 'Active human membership required.' using errcode = '42501';
  end if;
  if p_request_id is null or p_name is null then
    raise exception 'A name and a request id are required.' using errcode = '22023';
  end if;
  name_value := internal.normalize_bot_name(p_name);
  instructions_value := btrim(replace(replace(coalesce(p_instructions_md, ''), E'\r\n', E'\n'), E'\r', E'\n'),
    E' \t\n');
  job_value := internal.normalize_bot_job(coalesce(p_job, ''));
  look_value := coalesce(p_look, 'classic');
  color_value := coalesce(p_color, 'indigo');
  digest := sha256(convert_to((case
    when job_value = '' and look_value = 'classic' and color_value = 'indigo'
      then jsonb_build_array(name_value, instructions_value)
    else jsonb_build_array(name_value, instructions_value, job_value, look_value, color_value)
  end)::text, 'UTF8'));

  select m.* into member from public.workspace_members m
  where m.workspace_id = p_workspace_id and m.user_id = auth.uid() and m.kind = 'human' and m.is_active
  for share;
  if not found then
    raise exception 'Active human membership required.' using errcode = '42501';
  end if;
  -- One create or unarchive at a time per owner, so the caps cannot race.
  perform pg_advisory_xact_lock(hashtextextended('wallie.bot_owner:' || member.id::text, 0));

  select b.* into bot from public.bots b
  where b.owner_member_id = member.id and b.create_request_id = p_request_id;
  if found then
    if bot.create_request_digest <> digest then
      raise exception 'This request id was already used for different input.' using errcode = 'P0005';
    end if;
    return bot;
  end if;

  perform internal.assert_workspace_accepts_work(p_workspace_id);
  perform internal.assert_bot_name(name_value);
  if regexp_replace(instructions_value, E'[\n\t]', '', 'g') ~ '[\u0001-\u001f\u007f-\u009f]' then
    raise exception 'Instructions cannot contain control characters other than newline and tab.'
      using errcode = '22023';
  end if;
  if length(instructions_value) > 20000 then
    raise exception 'Instructions can be at most 20000 characters.' using errcode = '22023';
  end if;
  perform internal.assert_bot_profile(job_value, look_value, color_value);

  insert into public.bots (workspace_id, owner_member_id, is_default)
  values (p_workspace_id, member.id, true)
  on conflict (workspace_id, owner_member_id) where is_default do nothing;

  select * into limits from internal.bot_limits();
  perform internal.assert_bot_active_capacity(p_workspace_id, member.id);
  select count(*) into total_count from public.bots b
  where (b.workspace_id, b.owner_member_id) = (p_workspace_id, member.id);
  if total_count >= limits.total_per_member then
    raise exception 'You can have at most % bots in a workspace, archived ones included.', limits.total_per_member
      using errcode = 'PT429', detail = 'total_limit';
  end if;
  if exists (
    select 1 from public.bots b
    where (b.workspace_id, b.owner_member_id) = (p_workspace_id, member.id) and lower(b.name) = lower(name_value)
  ) then
    raise exception 'You already have a bot with this name.' using errcode = '23505';
  end if;

  begin
    insert into public.bots (workspace_id, owner_member_id, name, is_default, instructions_md,
      job, look, color, create_request_id, create_request_digest)
    values (p_workspace_id, member.id, name_value, false, instructions_value,
      job_value, look_value, color_value, p_request_id, digest)
    returning * into bot;
  exception when unique_violation then
    raise exception 'You already have a bot with this name.' using errcode = '23505';
  end;
  return bot;
end;
$$;

revoke all on function public.create_bot(uuid, text, text, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.create_bot(uuid, text, text, uuid, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- set_bot_profile
-- ---------------------------------------------------------------------------

-- Changes any of the name, job, look and colour of one of the caller's bots
-- in one statement and returns the bot; null leaves a field as it is, and at
-- least one must be given (22023). Owner only (42501, also for a missing
-- bot). An archived bot is P0003 and a deleting workspace P0010. The default
-- bot keeps its name "Wallie", look classic and colour indigo: a value that
-- would change one of them is PT403 (the same value is accepted); its job may
-- change. The name follows rename_bot (22023 without HINT, 23505 for a name
-- another of the caller's bots uses, ignoring case); the job, look and colour
-- internal.assert_bot_profile (22023 with HINT job, look or color). Values
-- equal to the stored ones write nothing.
create function public.set_bot_profile(
  p_bot_id uuid,
  p_name text default null,
  p_job text default null,
  p_look text default null,
  p_color text default null
) returns public.bots
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  bot public.bots;
  name_value text;
  job_value text;
begin
  bot := internal.lock_owned_bot(p_bot_id, false);
  if num_nonnulls(p_name, p_job, p_look, p_color) = 0 then
    raise exception 'Nothing to change.' using errcode = '22023';
  end if;
  if bot.status = 'archived' then
    raise exception 'Bot is archived.' using errcode = 'P0003';
  end if;
  perform internal.assert_workspace_accepts_work(bot.workspace_id);
  name_value := coalesce(internal.normalize_bot_name(p_name), bot.name);
  job_value := coalesce(internal.normalize_bot_job(p_job), bot.job);
  if bot.is_default and (name_value <> bot.name or coalesce(p_look, bot.look) <> bot.look
      or coalesce(p_color, bot.color) <> bot.color) then
    raise exception 'The default bot keeps its name, look and colour.' using errcode = 'PT403';
  end if;
  if p_name is not null then
    perform internal.assert_bot_name(name_value);
  end if;
  perform internal.assert_bot_profile(job_value, p_look, p_color);
  if (name_value, job_value, coalesce(p_look, bot.look), coalesce(p_color, bot.color))
      = (bot.name, bot.job, bot.look, bot.color) then
    return bot;
  end if;
  if name_value <> bot.name and exists (
    select 1 from public.bots b
    where (b.workspace_id, b.owner_member_id) = (bot.workspace_id, bot.owner_member_id)
      and b.id <> bot.id and lower(b.name) = lower(name_value)
  ) then
    raise exception 'You already have a bot with this name.' using errcode = '23505';
  end if;
  begin
    update public.bots b
    set name = name_value, job = job_value, look = coalesce(p_look, bot.look), color = coalesce(p_color, bot.color)
    where b.id = bot.id
    returning b.* into strict bot;
  exception when unique_violation then
    raise exception 'You already have a bot with this name.' using errcode = '23505';
  end;
  return bot;
end;
$$;

revoke all on function public.set_bot_profile(uuid, text, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.set_bot_profile(uuid, text, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- list_my_bots: profile, preview and activity
-- ---------------------------------------------------------------------------

-- Safe to drop: its callers (the bots route, the Wallie page and the unread
-- subscription) read named columns, and the replacement keeps every column
-- in its place and appends the new ones. The row type changes, which
-- create or replace cannot do. Grants are restored as they were.
-- squawk-ignore ban-drop-function
drop function public.list_my_bots(uuid);

-- The caller's bots in the workspace, the default first, then oldest first,
-- as before (20261220204300_bot_management), plus: job, look and colour; the
-- newest member message or reply (kind 'message' by 'user' or 'bot', never a
-- tool step, card or notice) as plain text of at most 140 characters
-- (internal.bot_message_preview) and who wrote it ('user' or 'bot'), both
-- null without one; and whether the bot has a queued or running turn. No rows
-- when the caller is not an active human member. Bounded by the total cap
-- (50 bots), with one index probe per bot for the preview
-- (bot_messages_conversation_idx) and one for the turns
-- (bot_turns_active_bot_idx).
create function public.list_my_bots(p_workspace_id uuid)
returns table (
  bot_id uuid,
  name text,
  is_default boolean,
  status public.bot_status,
  unread integer,
  last_read_sequence integer,
  last_message_sequence integer,
  last_activity_at timestamptz,
  created_at timestamptz,
  job text,
  look text,
  color text,
  preview_text text,
  preview_author text,
  has_active_turn boolean
)
    language plpgsql stable security definer
    set search_path to ''
    as $$
begin
  if auth.uid() is null or p_workspace_id is null then return; end if;
  return query
  select bot.id, bot.name, bot.is_default, bot.status,
    internal.bot_unread_count(bot.id, bot.last_read_sequence),
    bot.last_read_sequence, bot.last_message_sequence,
    (select message.created_at from public.bot_messages message
      where message.bot_id = bot.id and message.sequence = bot.last_message_sequence),
    bot.created_at,
    bot.job, bot.look, bot.color,
    internal.bot_message_preview(preview.body_md),
    preview.author::text,
    exists (
      select 1 from public.bot_turns turn
      where turn.bot_id = bot.id and turn.status in ('queued', 'running')
    )
  from public.bots bot
  join public.workspace_members member on member.id = bot.owner_member_id
    and member.workspace_id = bot.workspace_id
  left join lateral (
    select message.author, message.body_md from public.bot_messages message
    where message.bot_id = bot.id and message.kind = 'message' and message.author in ('user', 'bot')
    order by message.sequence desc
    limit 1
  ) preview on true
  where bot.workspace_id = p_workspace_id
    and member.user_id = auth.uid() and member.kind = 'human' and member.is_active
  order by bot.is_default desc, bot.created_at, bot.id;
end;
$$;

revoke all on function public.list_my_bots(uuid) from public, anon, authenticated, service_role;
grant execute on function public.list_my_bots(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- begin_bot_turn: adds bot_job
-- ---------------------------------------------------------------------------

-- Unchanged from 20261220204700_bot_model except for `bot_job`, the bot's
-- job ('' when it has none). The runner puts it next to bot_name in the
-- untrusted workspace context; it is data, never instructions.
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
  brief jsonb;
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

  if turn.brief_of_message_id is not null then
    select jsonb_strip_nulls(jsonb_build_object(
        'notice_message_id', notice.id,
        'notice_sequence', notice.sequence,
        'notice', notice.body_md,
        'event', notice.payload->'event',
        'session', notice.payload->'session',
        'stage', notice.payload->'stage',
        'artifact', notice.payload->'artifact',
        'reason', notice.payload->'reason'
      ))
    into brief
    from public.bot_messages notice
    where (notice.id, notice.bot_id) = (turn.brief_of_message_id, bot.id);
  end if;

  return jsonb_build_object(
    'bot_id', bot.id,
    'bot_name', bot.name,
    'bot_job', bot.job,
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
    'notes', internal.bot_note_list(bot.id),
    'brief', brief,
    'model', bot.model
  );
end;
$$;
