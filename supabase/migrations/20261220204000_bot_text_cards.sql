-- Migration: bot cards that carry text the bot drafted
--
-- Extends the action cards of 20261220203800_bot_action_cards.sql
-- (docs/architecture/bots.md, "Action cards"). The bot still only proposes:
-- the member reads the complete text on the card and clicks Confirm, and the
-- member's own browser sends that exact text to the member's own existing
-- route. Nothing here changes or creates a session.
--
-- 1. `internal.bot_card_input_limits`: the longest text a card may carry,
--    per field. Feedback (4,000) and answers (2,000) are what the target
--    routes accept; a session title is at most 200; a session prompt at most
--    6,000, so the whole card stays inside the 32 KiB payload bound.
-- 2. `internal.bot_card_input_problem`: why a drafted text cannot be stored
--    (empty, too long, leading or trailing whitespace, control characters
--    other than newline and tab, invisible or bidirectional formatting
--    characters), or null. A problem refuses the proposal; text is never cut.
-- 3. `public.propose_bot_session_action` gains `p_input jsonb` and three
--    actions. `request_changes` (`{feedback}`) and `answer_clarification`
--    (`{answer}`) are session actions with the identities their routes need,
--    resolved here. `create_session` (`{factory, title?, prompt}`, no session
--    number) writes a card of the new kind `new_session`. The old 7-argument
--    signature is dropped: `p_session_number` and `p_input` now default to
--    null, so existing named-argument callers are unchanged.
-- 4. `public.resolve_bot_card` also resolves `new_session` cards.

set lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------

-- The one place the drafted-text limits live (code points, as the routes
-- count them). src/lib/bots/contracts.ts BOT_CARD_INPUT_LIMITS mirrors them.
create function internal.bot_card_input_limits(
  out feedback integer,
  out answer integer,
  out prompt integer,
  out title integer
)
    language sql immutable
    set search_path to ''
    as $$
  select 4000, 2000, 6000, 200
$$;

revoke all on function internal.bot_card_input_limits() from public, anon, authenticated, service_role;

-- Why a drafted text cannot go on a card, or null when it can. The member must
-- see exactly what Confirm sends, so the text has to arrive trimmed (the
-- routes trim; JavaScript's trim also removes the listed Unicode spaces), must
-- not hide characters (C0/C1 controls other than newline and tab, zero-width
-- and bidirectional formatting characters), and must fit. A single-line text
-- also refuses newline and tab.
create function internal.bot_card_input_problem(p_text text, p_limit integer, p_single_line boolean)
returns text
    language sql immutable
    set search_path to ''
    as $$
  select case
    when p_text is null
      or p_text !~ '[^[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]' then 'empty'
    when char_length(p_text) > p_limit then 'too_long'
    when p_text ~ '^[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'
      or p_text ~ '[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]$' then 'untrimmed'
    when case when p_single_line then p_text else translate(p_text, E'\n\t', '') end ~ '[[:cntrl:]]'
      then 'control_characters'
    when p_text ~ '[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]' then 'invisible_characters'
  end
$$;

revoke all on function internal.bot_card_input_problem(text, integer, boolean)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Worker RPC: propose a session action (service role only)
-- ---------------------------------------------------------------------------

-- Safe to drop: the only caller is the bot worker, which calls by name, and a
-- call with the old seven named arguments resolves to the replacement below
-- (the new p_input defaults to null). Keeping both would make those calls
-- ambiguous.
-- squawk-ignore ban-drop-function
drop function public.propose_bot_session_action(uuid, uuid, uuid, integer, uuid, text, integer);

-- Appends an action card, or refuses. Unchanged for approve, retry, cancel,
-- archive and unarchive (p_input must be null for them). New:
--
-- * request_changes, p_input {feedback}: the artifact awaiting the owner's
--   review, as approve checks it (awaiting review, not archived, the owner may
--   review the stage), except that an open blocking thread does not refuse:
--   requesting changes is how a member answers one. A pending clarification
--   on the artifact refuses (clarification_pending): the Inbox then lists the
--   question, not a review, and the session page offers the answer form
--   instead of Request changes. An exhausted budget refuses (budget_exhausted),
--   because the card promises a rerun. `expected` holds the stage, artifact,
--   version and review revision the phase-action route checks.
-- * answer_clarification, p_input {answer}: the question pending on the
--   session's current specification artifact, as the Inbox lists it.
--   `expected` adds the clarification id and its question text (at most 800
--   characters, the column's own bound).
-- * create_session, p_input {factory, title?, prompt}, no session number: a
--   `new_session` card for a factory the owner can access, that is active and
--   that can start a session as the New session dialog would: a published
--   definition (`expected.scope = 'factory'` with its digest), or the
--   workspace's default factory without one (`scope = 'workspace_default'`).
--
-- Drafted text that cannot be stored refuses with invalid_arguments and a
-- reason `<field>_<problem>` (plus `limit` for too_long). Replaying a stored
-- step returns its card only when the action, session number and every
-- drafted byte match; anything else is P0005.
--
-- Lock order: the review check may share-lock live pipeline stage rows, then
-- the bot row, then the turn row (the documented bot -> turn order).
create function public.propose_bot_session_action(
  p_turn_id uuid,
  p_attempt_id uuid,
  p_lease_id uuid,
  p_step integer,
  p_message_request_id uuid,
  p_action text,
  p_session_number integer default null,
  p_input jsonb default null
) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  owner public.workspace_members;
  turn public.bot_turns;
  bot public.bots;
  prior public.bot_messages;
  target public.sessions;
  stage public.pipeline_stages;
  artifact public.session_artifacts;
  question public.session_specification_clarifications;
  factory public.factories;
  latest public.agent_runs;
  active public.agent_runs;
  limits record;
  input_value jsonb;
  input_keys text[];
  field text;
  problem text;
  field_limit integer;
  digest text;
  workspace_slug text;
  per_turn integer;
  per_rolling_day integer;
  turn_cards integer;
  day_cards integer;
  label text;
  body text;
  expected jsonb;
  session_ref jsonb;
  payload jsonb;
  card public.bot_messages;
begin
  owner := internal.bot_turn_owner(p_turn_id, p_attempt_id, p_lease_id);
  if p_action is null or p_action not in ('approve', 'retry', 'cancel', 'archive', 'unarchive',
    'request_changes', 'answer_clarification', 'create_session') then
    raise exception 'Unknown session action.' using errcode = '22023';
  end if;
  if p_step is null or p_step < 0 or (p_session_number is null) <> (p_action = 'create_session') then
    raise exception 'A non-negative step, and a session number except for a new session, are required.'
      using errcode = '22023';
  end if;
  if p_message_request_id is distinct from internal.bot_step_uuid('wallie.bot-turn-message.v1', p_turn_id, p_step) then
    raise exception 'The message request id does not belong to this turn and step.' using errcode = '22023';
  end if;

  -- The input's shape: exactly the fields of the action, as JSON strings.
  if p_input is not null then
    if jsonb_typeof(p_input) <> 'object' then
      raise exception 'The input must be an object.' using errcode = '22023';
    end if;
    select coalesce(array_agg(k order by k), '{}') into input_keys from jsonb_object_keys(p_input) k;
  end if;
  case p_action
  when 'request_changes' then
    if input_keys is distinct from array['feedback'] or jsonb_typeof(p_input->'feedback') <> 'string' then
      raise exception 'request_changes takes {feedback}.' using errcode = '22023';
    end if;
    input_value := jsonb_build_object('feedback', p_input->'feedback');
  when 'answer_clarification' then
    if input_keys is distinct from array['answer'] or jsonb_typeof(p_input->'answer') <> 'string' then
      raise exception 'answer_clarification takes {answer}.' using errcode = '22023';
    end if;
    input_value := jsonb_build_object('answer', p_input->'answer');
  when 'create_session' then
    if input_keys is null or not input_keys <@ array['factory', 'prompt', 'title']
      or jsonb_typeof(p_input->'factory') is distinct from 'string'
      or jsonb_typeof(p_input->'prompt') is distinct from 'string'
      or coalesce(jsonb_typeof(p_input->'title'), 'null') not in ('string', 'null') then
      raise exception 'create_session takes {factory, title?, prompt}.' using errcode = '22023';
    end if;
    input_value := jsonb_build_object('title', coalesce(p_input->'title', 'null'::jsonb), 'prompt', p_input->'prompt');
  else
    if p_input is not null then
      raise exception 'This action takes no input.' using errcode = '22023';
    end if;
  end case;
  select t.* into strict turn from public.bot_turns t where t.id = p_turn_id;

  -- A card this step already stored: return it unchanged.
  select message.* into prior from public.bot_messages message
  where message.bot_id = turn.bot_id and message.request_id = p_message_request_id;
  if found then
    if prior.kind <> 'card' or prior.turn_id is distinct from p_turn_id
      or prior.payload->>'action' is distinct from p_action
      or prior.payload->'session'->>'number' is distinct from p_session_number::text
      or prior.payload->'input' is distinct from input_value
      or (p_action = 'create_session' and prior.payload->'factory'->>'slug' is distinct from p_input->>'factory') then
      raise exception 'This message request id was already used for different input.' using errcode = 'P0005';
    end if;
    return jsonb_strip_nulls(jsonb_build_object('status', 'confirmation_requested', 'replayed', true,
      'card', jsonb_build_object('message_id', prior.id),
      'session', (prior.payload->'session') - 'workspace_id' - 'factory_id',
      'factory', (prior.payload->'factory') - 'id'));
  end if;

  if not internal.bot_turn_has_member_message(p_turn_id) then
    return jsonb_build_object('status', 'refused', 'code', 'not_allowed_on_this_turn');
  end if;

  -- Drafted text: refused, never cut.
  if input_value is not null then
    select l.* into limits from internal.bot_card_input_limits() l;
    case p_action
    when 'request_changes' then
      field := 'feedback';
      field_limit := limits.feedback;
      problem := internal.bot_card_input_problem(input_value->>'feedback', field_limit, false);
    when 'answer_clarification' then
      field := 'answer';
      field_limit := limits.answer;
      problem := internal.bot_card_input_problem(input_value->>'answer', field_limit, false);
    else
      if input_value->>'title' is not null then
        field := 'title';
        field_limit := limits.title;
        problem := internal.bot_card_input_problem(input_value->>'title', field_limit, true);
      end if;
      if problem is null then
        field := 'prompt';
        field_limit := limits.prompt;
        problem := internal.bot_card_input_problem(input_value->>'prompt', field_limit, false);
      end if;
    end case;
    if problem is not null then
      return jsonb_build_object('status', 'refused', 'code', 'invalid_arguments', 'reason', field || '_' || problem)
        || case when problem = 'too_long' then jsonb_build_object('limit', field_limit) else '{}'::jsonb end;
    end if;
  end if;

  if p_action = 'create_session' then
    -- The factory as the New session dialog offers it to this member.
    select f.* into factory from public.factories f
    where f.workspace_id = owner.workspace_id and f.slug = p_input->>'factory';
    if factory.id is null or not internal.member_can_access_factory(factory.workspace_id, factory.id, owner.id) then
      return jsonb_build_object('status', 'refused', 'code', 'not_found', 'reason', 'factory_not_found');
    end if;
    if factory.status <> 'active' then
      return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'factory_archived');
    end if;
    -- The active definition is the newest activation's revision
    -- (loadActiveFactoryExecution); POST /api/sessions checks its digest.
    select revision.canonical_digest into digest
    from public.factory_definition_activations activation
    join public.factory_definition_revisions revision
      on (revision.workspace_id, revision.factory_id, revision.id) =
        (activation.workspace_id, activation.factory_id, activation.revision_id)
    where (activation.workspace_id, activation.factory_id) = (factory.workspace_id, factory.id)
    order by activation.activation_number desc
    limit 1;
    if digest is null and not factory.is_default then
      return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'factory_definition_required');
    end if;
    expected := jsonb_build_object('scope', case when digest is null then 'workspace_default' else 'factory' end,
      'definition_digest', digest);
    body := 'Start a new session in ' || internal.bot_card_text(factory.name, 120)
      || coalesce(': "' || nullif(internal.bot_card_text(input_value->>'title', 120), '') || '"', '') || '.';
  else
    target := internal.bot_owner_session(owner, p_session_number, null);
    if target.id is null then
      return jsonb_build_object('status', 'refused', 'code', 'not_found');
    end if;
    label := '#' || target.number || ' "' || internal.bot_card_text(target.title, 120) || '"';

    select run.* into latest from public.agent_runs run
    where run.workspace_id = target.workspace_id and run.session_id = target.id
    order by run.created_at desc, run.id desc limit 1;
    select run.* into active from public.agent_runs run
    where run.workspace_id = target.workspace_id and run.session_id = target.id
      and run.status in ('queued', 'started', 'running')
    order by run.created_at desc, run.id desc limit 1;

    case p_action
    when 'approve', 'request_changes' then
      if target.archived_at is not null then
        return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'archived');
      end if;
      if target.phase_status <> 'awaiting_review' or target.current_artifact_id is null
        or target.current_stage_id is null then
        return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'not_awaiting_review');
      end if;
      select a.* into artifact from public.session_artifacts a
      where (a.id, a.workspace_id, a.session_id, a.stage_id, a.version) =
        (target.current_artifact_id, target.workspace_id, target.id, target.current_stage_id,
          target.current_artifact_version);
      select s.* into stage from internal.session_execution_stages(target) s where s.id = target.current_stage_id;
      if artifact.id is null or stage.id is null then
        return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'not_awaiting_review');
      end if;
      -- The Inbox's viewer check: the stage's approver list, else owners and admins.
      if not internal.can_review_session_stage(target.id, target.workspace_id, stage.id, owner) then
        return jsonb_build_object('status', 'refused', 'code', 'not_allowed', 'reason', 'not_an_approver');
      end if;
      if exists (
        select 1 from public.session_specification_clarifications pending
        where (pending.workspace_id, pending.session_id, pending.artifact_id) =
          (target.workspace_id, target.id, artifact.id) and pending.status = 'pending'
      ) then
        return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'clarification_pending');
      end if;
      if p_action = 'approve' and exists (
        select 1 from public.artifact_review_threads thread
        where (thread.workspace_id, thread.session_id) = (target.workspace_id, target.id)
          and thread.kind = 'blocking' and thread.status = 'open'
      ) then
        return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'blocking_feedback_open');
      end if;
      if p_action = 'request_changes' and target.execution_exhaustion_code is not null then
        return jsonb_build_object('status', 'refused', 'code', 'budget_exhausted',
          'reason', target.execution_exhaustion_code);
      end if;
      expected := jsonb_build_object('stage_id', stage.id, 'stage_slug', left(stage.slug, 60),
        'stage_name', internal.bot_card_text(stage.name, 80), 'artifact_id', artifact.id,
        'artifact_version', artifact.version, 'review_revision', target.artifact_review_revision);
      body := case p_action when 'approve' then 'Approve the ' else 'Request changes to the ' end
        || internal.bot_card_text(stage.name, 80) || ' stage (version ' || artifact.version || ') of ' || label || '.';
    when 'answer_clarification' then
      if target.archived_at is not null then
        return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'archived');
      end if;
      -- The Inbox's clarification target (internal.factory_live_review_targets).
      select pending.* into question
      from public.session_specification_clarifications pending
      join public.session_selected_stages selected
        on (selected.workspace_id, selected.session_id, selected.stage_id) =
          (target.workspace_id, target.id, target.current_stage_id)
      where (pending.workspace_id, pending.factory_id, pending.session_id, pending.stage_id,
          pending.artifact_id, pending.artifact_version) =
        (target.workspace_id, target.factory_id, target.id, target.specification_stage_id,
          target.current_artifact_id, target.current_artifact_version)
        and pending.stage_id = target.current_stage_id and pending.status = 'pending'
        and target.phase_status = 'awaiting_review';
      select s.* into stage from internal.session_execution_stages(target) s where s.id = target.current_stage_id;
      if question.id is null or stage.id is null then
        return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'no_pending_clarification');
      end if;
      if target.execution_exhaustion_code is not null then
        return jsonb_build_object('status', 'refused', 'code', 'budget_exhausted',
          'reason', target.execution_exhaustion_code);
      end if;
      expected := jsonb_build_object('stage_id', stage.id, 'stage_slug', left(stage.slug, 60),
        'stage_name', internal.bot_card_text(stage.name, 80), 'clarification_id', question.id,
        'question', left(question.question, 800), 'artifact_id', question.artifact_id,
        'artifact_version', question.artifact_version, 'review_revision', target.artifact_review_revision);
      body := 'Answer the question on the ' || internal.bot_card_text(stage.name, 80) || ' stage (version '
        || question.artifact_version || ') of ' || label || '.';
    when 'retry' then
      if target.archived_at is not null then
        return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'archived');
      end if;
      if target.phase_status = 'approved' then
        return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'approved');
      end if;
      if active.id is not null then
        return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'run_active');
      end if;
      if latest.id is null or latest.status not in ('error', 'canceled') then
        return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'latest_run_not_failed');
      end if;
      if target.execution_exhaustion_code is not null then
        return jsonb_build_object('status', 'refused', 'code', 'budget_exhausted',
          'reason', target.execution_exhaustion_code);
      end if;
      expected := jsonb_build_object('run_id', latest.id, 'run_status', latest.status,
        'stage_slug', left(latest.stage_slug, 60), 'stage_name', nullif(internal.bot_card_text(latest.stage_name, 80), ''));
      body := 'Retry the ' || case when latest.status = 'error' then 'failed' else 'canceled' end
        || coalesce(' ' || nullif(internal.bot_card_text(latest.stage_name, 80), ''), '')
        || ' run of ' || label || '.';
    when 'cancel' then
      if target.archived_at is not null then
        return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'archived');
      end if;
      -- A generating session stops through the session's cancel command; a
      -- re-run queued after a rejection (phase rejected) only through the run's.
      if active.id is null or target.phase_status not in ('in_progress', 'rejected') then
        return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'nothing_running');
      end if;
      expected := jsonb_build_object('run_id', active.id,
        'cancel_via', case when target.phase_status = 'in_progress' then 'session' else 'run' end,
        'stage_slug', left(active.stage_slug, 60), 'stage_name', nullif(internal.bot_card_text(active.stage_name, 80), ''));
      body := 'Stop the running'
        || coalesce(' ' || nullif(internal.bot_card_text(active.stage_name, 80), ''), '')
        || ' work of ' || label || '.';
    when 'archive' then
      if target.archived_at is not null then
        return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'already_archived');
      end if;
      expected := jsonb_build_object('archived_at', null, 'run_id', active.id);
      body := 'Archive ' || label || '.'
        || case when active.id is not null then ' This also stops its running work.' else '' end;
    when 'unarchive' then
      if target.archived_at is null then
        return jsonb_build_object('status', 'refused', 'code', 'invalid_state', 'reason', 'not_archived');
      end if;
      expected := jsonb_build_object('archived_at', target.archived_at);
      body := 'Unarchive ' || label || '.';
    end case;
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

  -- One budget for every card kind.
  select limits_row.per_turn, limits_row.per_rolling_day into per_turn, per_rolling_day
  from internal.bot_card_limits() limits_row;
  select count(*) filter (where message.turn_id = p_turn_id),
    count(*) filter (where message.created_at > clock_timestamp() - interval '24 hours')
  into turn_cards, day_cards
  from public.bot_messages message
  where message.bot_id = bot.id and message.kind = 'card' and message.author = 'bot';
  if turn_cards >= per_turn then
    return jsonb_build_object('status', 'refused', 'code', 'limit_reached', 'reason', 'per_turn', 'limit', per_turn);
  end if;
  if day_cards >= per_rolling_day then
    return jsonb_build_object('status', 'refused', 'code', 'limit_reached', 'reason', 'per_day',
      'limit', per_rolling_day);
  end if;

  select w.slug into strict workspace_slug from public.workspaces w where w.id = owner.workspace_id;
  payload := jsonb_build_object(
    'card', case when p_action = 'create_session' then 'new_session' else 'session_action' end,
    'version', 1,
    'action', p_action,
    'step', p_step,
    'request_id', internal.bot_step_uuid('wallie.bot-card-command.v1', p_turn_id, p_step),
    'resolution_request_id', internal.bot_step_uuid('wallie.bot-card-resolution.v1', p_turn_id, p_step),
    'expires_at', clock_timestamp() + interval '24 hours',
    'expected', expected
  );
  if p_action = 'create_session' then
    payload := payload || jsonb_build_object(
      'workspace', jsonb_build_object('id', owner.workspace_id, 'slug', workspace_slug),
      'factory', jsonb_build_object('id', factory.id, 'slug', factory.slug,
        'name', internal.bot_card_text(factory.name, 120), 'is_default', factory.is_default),
      'input', input_value);
  else
    session_ref := jsonb_build_object(
      'id', target.id,
      'number', target.number,
      'title', left(target.title, 200),
      'path', '/w/' || workspace_slug || '/sessions/' || target.number
    );
    payload := payload || jsonb_build_object('session', session_ref
      || jsonb_build_object('workspace_id', target.workspace_id, 'factory_id', target.factory_id));
    if input_value is not null then
      payload := payload || jsonb_build_object('input', input_value);
    end if;
  end if;
  card := internal.append_bot_message(bot, p_turn_id, p_message_request_id, 'bot', 'card', body, payload);
  if p_action = 'create_session' then
    return jsonb_build_object('status', 'confirmation_requested', 'card', jsonb_build_object('message_id', card.id),
      'factory', jsonb_build_object('slug', factory.slug, 'name', internal.bot_card_text(factory.name, 120)));
  end if;
  return jsonb_build_object('status', 'confirmation_requested',
    'card', jsonb_build_object('message_id', card.id), 'session', session_ref);
end;
$$;

revoke all on function public.propose_bot_session_action(uuid, uuid, uuid, integer, uuid, text, integer, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.propose_bot_session_action(uuid, uuid, uuid, integer, uuid, text, integer, jsonb)
  to service_role;

-- ---------------------------------------------------------------------------
-- Authenticated RPC: resolve a card
-- ---------------------------------------------------------------------------

-- Unchanged from 20261220203800_bot_action_cards.sql except that a
-- `new_session` card can be resolved too.
create or replace function public.resolve_bot_card(
  p_bot_id uuid,
  p_card_message_id uuid,
  p_outcome text,
  p_result_code text default null
) returns public.bot_messages
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  bot public.bots;
  card public.bot_messages;
  prior public.bot_messages;
  resolution_id uuid;
begin
  if auth.uid() is null or p_bot_id is null then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  if p_card_message_id is null or p_outcome is null or p_outcome not in ('confirmed', 'dismissed', 'failed') then
    raise exception 'A card and an outcome of confirmed, dismissed or failed are required.' using errcode = '22023';
  end if;
  if p_result_code is not null and p_result_code !~ '^[a-z][a-z0-9_]{0,63}$' then
    raise exception 'A result code is a short lowercase code.' using errcode = '22023';
  end if;
  -- Authorize before locking, as post_bot_message does.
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

  select message.* into card from public.bot_messages message
  where message.bot_id = bot.id and message.id = p_card_message_id
    and message.kind = 'card' and message.author = 'bot';
  if not found then
    raise exception 'Card not found.' using errcode = 'P0002';
  end if;
  if coalesce(card.payload->>'card', '') not in ('session_action', 'new_session')
    or coalesce(card.payload->>'resolution_request_id', '')
      !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'This card cannot be resolved.' using errcode = '22023';
  end if;
  resolution_id := (card.payload->>'resolution_request_id')::uuid;

  select message.* into prior from public.bot_messages message
  where message.bot_id = bot.id and message.request_id = resolution_id;
  if found then
    if prior.kind <> 'notice' or prior.payload->>'card_message_id' is distinct from card.id::text
      or prior.payload->>'outcome' is distinct from p_outcome
      or prior.payload->>'result_code' is distinct from p_result_code then
      raise exception 'This card was already resolved differently.' using errcode = 'P0005';
    end if;
    return prior;
  end if;

  if bot.status = 'archived' then
    raise exception 'Bot is archived.' using errcode = 'P0003';
  end if;
  perform internal.assert_workspace_accepts_work(bot.workspace_id);

  return internal.append_bot_message(bot, null, resolution_id, 'system', 'notice',
    case p_outcome when 'confirmed' then 'Confirmed.' when 'dismissed' then 'Dismissed.' else 'Failed.' end,
    jsonb_build_object('code', 'card_resolved', 'card_message_id', card.id, 'outcome', p_outcome,
      'result_code', p_result_code));
end;
$$;
