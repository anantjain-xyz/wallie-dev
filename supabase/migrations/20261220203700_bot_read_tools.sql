-- Migration: bot read tools
--
-- The remaining read tools of the bot (docs/architecture/bots.md). Like
-- list_bot_owner_sessions and get_bot_owner_session, each is a service-role
-- RPC fenced by the turn lease through internal.bot_turn_owner(), and reads as
-- the bot's owner: it returns only what that member could read in the app, and
-- a session the owner cannot read is indistinguishable from a missing one.
--
-- 1. `public.list_bot_owner_inbox`: the owner's Inbox, the same targets and
--    viewer check as public.get_factory_inbox / get_factory_inbox_counts.
-- 2. `public.get_bot_owner_artifact`: one stage artifact of a session with its
--    body cut to fit, plus the stages and versions that exist.
-- 3. `public.list_bot_owner_session_runs`: a session's runs, newest first, with
--    the recorded failure classification and usage, and totals.
-- 4. `public.get_bot_owner_session_conversation`: the session's conversation,
--    newest last, and its clarification questions.
--
-- Every list has a hard row limit and has_more, and every text field a cap, so
-- one result stays under the runner's 12,000-character tool-result limit
-- before the runner trims anything. Nothing here writes.

set lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------

-- The owner's session by number or id, or null when the owner could not read
-- it through RLS (missing, another workspace, a benchmark session, or a
-- factory the owner cannot access). The same visibility as
-- get_bot_owner_session. 22023 unless exactly one identifier is given.
create function internal.bot_owner_session(
  p_owner public.workspace_members,
  p_session_number integer,
  p_session_id uuid
) returns public.sessions
    language plpgsql stable
    set search_path to ''
    as $$
declare
  target public.sessions;
begin
  if (p_session_number is null) = (p_session_id is null) then
    raise exception 'Name the session by number or by id.' using errcode = '22023';
  end if;
  select s.* into target from public.sessions s
  where s.workspace_id = p_owner.workspace_id
    and s.execution_purpose = 'production'
    and (s.number = p_session_number or s.id = p_session_id);
  if not found or not internal.member_can_access_factory(target.workspace_id, target.factory_id, p_owner.id) then
    return null;
  end if;
  return target;
end;
$$;

revoke all on function internal.bot_owner_session(public.workspace_members, integer, uuid)
  from public, anon, authenticated, service_role;

-- How a session is named in every session-scoped tool result.
create function internal.bot_session_reference(p_session public.sessions)
returns jsonb
    language sql stable
    set search_path to ''
    as $$
  select jsonb_build_object(
    'id', p_session.id,
    'number', p_session.number,
    'title', left(p_session.title, 200),
    'path', '/w/' || workspace.slug || '/sessions/' || p_session.number
  )
  from public.workspaces workspace where workspace.id = p_session.workspace_id
$$;

revoke all on function internal.bot_session_reference(public.sessions)
  from public, anon, authenticated, service_role;

-- What happened to one artifact: approved (an approval receipt),
-- changes_requested (review feedback was submitted on it), answered (a
-- clarification on it was answered), awaiting_review (the session's current
-- artifact while it awaits review), otherwise none (superseded or not yet
-- reviewed).
create function internal.bot_artifact_decision(p_session public.sessions, p_artifact_id uuid)
returns text
    language sql stable
    set search_path to ''
    as $$
  select case
    when exists (
      select 1 from public.session_stage_approval_receipts receipt
      where (receipt.workspace_id, receipt.session_id, receipt.artifact_id) =
        (p_session.workspace_id, p_session.id, p_artifact_id)
    ) then 'approved'
    when exists (
      select 1 from public.artifact_feedback_batches batch
      where (batch.workspace_id, batch.session_id, batch.artifact_id) =
        (p_session.workspace_id, p_session.id, p_artifact_id)
        and not exists (
          select 1 from public.session_specification_clarifications question
          where question.session_id = p_session.id and question.feedback_batch_id = batch.id
        )
    ) then 'changes_requested'
    when exists (
      select 1 from public.session_specification_clarifications question
      where (question.workspace_id, question.session_id, question.artifact_id) =
        (p_session.workspace_id, p_session.id, p_artifact_id)
        and question.status = 'answered'
    ) then 'answered'
    when p_artifact_id = p_session.current_artifact_id and p_session.phase_status = 'awaiting_review'
      then 'awaiting_review'
    else 'none'
  end
$$;

revoke all on function internal.bot_artifact_decision(public.sessions, uuid)
  from public, anon, authenticated, service_role;

-- Cuts text so its JSON string encoding is at most p_max_json characters.
-- Dropping k characters shortens the encoding by at least k, so one cut by the
-- overflow is enough.
create function internal.bot_fit_json_text(p_text text, p_max_json integer)
returns text
    language plpgsql immutable
    set search_path to ''
    as $$
declare
  body text := left(coalesce(p_text, ''), p_max_json);
  overflow integer;
begin
  overflow := length(to_jsonb(body)::text) - p_max_json;
  if overflow > 0 then
    body := left(body, greatest(length(body) - overflow, 0));
  end if;
  return body;
end;
$$;

revoke all on function internal.bot_fit_json_text(text, integer)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Read tools (service role only)
-- ---------------------------------------------------------------------------

-- Read tool: what waits on the owner, as the Inbox shows it. The targets are
-- internal.factory_live_review_targets of every active factory the owner can
-- access (the Inbox page reads the active factories of its scope, and
-- get_factory_inbox_counts filters on status = 'active'); a review target is
-- kept only when internal.can_review_session_stage allows the owner, a
-- pending clarification always. Ordered and counted like get_factory_inbox;
-- counts ignore the kind filter like the Inbox's. The one addition is the RLS
-- session filter (production sessions only). At most 25 items, and fewer when
-- their JSON passes 10,000 characters (has_more is then true).
create function public.list_bot_owner_inbox(
  p_turn_id uuid,
  p_attempt_id uuid,
  p_lease_id uuid,
  p_kind text default null,
  p_factory_slug text default null,
  p_limit integer default 10
) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  owner public.workspace_members;
  workspace_slug text;
  row_limit integer := least(greatest(coalesce(p_limit, 10), 1), 25);
  result jsonb;
begin
  owner := internal.bot_turn_owner(p_turn_id, p_attempt_id, p_lease_id);
  if p_kind is not null and p_kind not in ('review', 'clarification') then
    raise exception 'Invalid Inbox kind.' using errcode = '22023';
  end if;
  select w.slug into strict workspace_slug from public.workspaces w where w.id = owner.workspace_id;

  with factories as materialized (
    select factory.id, factory.slug, factory.name
    from public.factories factory
    where factory.workspace_id = owner.workspace_id
      and factory.status = 'active'
      and (p_factory_slug is null or factory.slug = p_factory_slug)
      and internal.member_can_access_factory(factory.workspace_id, factory.id, owner.id)
  ), current_targets as materialized (
    select target.target_session as target_session, factory.slug as factory_slug, factory.name as factory_name,
      target.artifact_id, target.artifact_version, target.stage_id, target.stage_slug,
      target.clarification_id, target.occurred_at
    from factories factory
    cross join lateral internal.factory_live_review_targets(owner.workspace_id, factory.id) target
    where (target.target_session).execution_purpose = 'production'
      and case when target.clarification_id is not null then true
        else internal.can_review_session_stage((target.target_session).id, owner.workspace_id,
          (target.target_session).current_stage_id, owner) end
  ), counts as (
    select count(*) filter (where clarification_id is null) as review,
      count(*) filter (where clarification_id is not null) as clarification
    from current_targets
  ), page as materialized (
    select target.*, row_number() over (order by target.occurred_at desc, target.artifact_id desc) as rn
    from current_targets target
    where p_kind is null or (target.clarification_id is null) = (p_kind = 'review')
    order by target.occurred_at desc, target.artifact_id desc
    limit row_limit + 1
  ), shaped as (
    select target.rn, jsonb_build_object(
      'kind', case when target.clarification_id is null then 'review' else 'clarification' end,
      'session', jsonb_build_object(
        'number', (target.target_session).number,
        'title', left((target.target_session).title, 200),
        'path', '/w/' || workspace_slug || '/sessions/' || (target.target_session).number
      ),
      'factory', jsonb_build_object('slug', left(target.factory_slug, 60), 'name', left(target.factory_name, 80)),
      'stage', jsonb_build_object('slug', left(target.stage_slug, 60),
        'name', left(coalesce(stage.name, target.stage_slug), 80)),
      'artifact_version', target.artifact_version,
      'question', left(question.question, 300),
      'source', left(coalesce(source.author_label, 'Wallie'), 60),
      'has_blocking_feedback', exists (
        select 1 from public.artifact_review_threads thread
        where thread.workspace_id = owner.workspace_id and thread.session_id = (target.target_session).id
          and thread.kind = 'blocking' and thread.status = 'open'
      ),
      'waiting_since', target.occurred_at
    ) as item
    from page target
    left join lateral internal.session_execution_stages(target.target_session) stage on stage.id = target.stage_id
    left join public.session_specification_clarifications question on question.id = target.clarification_id
    left join lateral (
      select message.author_label from public.session_conversation_messages message
      where message.session_id = (target.target_session).id and message.artifact_id = target.artifact_id
        and message.kind = 'review_ready'
      order by message.sequence desc limit 1
    ) source on true
    where target.rn <= row_limit
  ), budgeted as (
    select shaped.*, sum(length(shaped.item::text)) over (order by shaped.rn) as running from shaped
  ), items as (
    select coalesce(jsonb_agg(budgeted.item order by budgeted.rn)
        filter (where budgeted.rn = 1 or budgeted.running <= 10000), '[]'::jsonb) as payload,
      coalesce(bool_or(budgeted.rn > 1 and budgeted.running > 10000), false) as cut
    from budgeted
  )
  select jsonb_build_object(
    'items', items.payload,
    'counts', jsonb_build_object('review', counts.review, 'clarification', counts.clarification),
    'has_more', items.cut or (select count(*) from page) > row_limit
  ) into result
  from counts cross join items;
  return result;
end;
$$;

revoke all on function public.list_bot_owner_inbox(uuid, uuid, uuid, text, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.list_bot_owner_inbox(uuid, uuid, uuid, text, text, integer) to service_role;

-- Read tool: one stage artifact of a session the owner can read, or null when
-- the session is not visible. Without a stage the stage of the session's
-- current artifact (else its current stage, else its newest artifact) is
-- used; without a version, that stage's latest. The body is cut so its JSON
-- encoding fits 6,500 characters (`truncated`). `stages` lists up to 10 stages
-- with artifacts and `versions` up to 10 versions of the chosen stage, newest
-- first. A visible session with no matching artifact has `artifact` null.
create function public.get_bot_owner_artifact(
  p_turn_id uuid,
  p_attempt_id uuid,
  p_lease_id uuid,
  p_session_number integer default null,
  p_session_id uuid default null,
  p_stage_slug text default null,
  p_version integer default null
) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  owner public.workspace_members;
  target public.sessions;
  chosen_slug text := nullif(btrim(left(p_stage_slug, 200)), '');
  chosen public.session_artifacts;
  full_body text;
  body text;
  stage_list jsonb;
  stages_more boolean;
  version_list jsonb;
  versions_more boolean;
  stage_name text;
begin
  owner := internal.bot_turn_owner(p_turn_id, p_attempt_id, p_lease_id);
  if p_version is not null and p_version < 1 then
    raise exception 'An artifact version is a positive integer.' using errcode = '22023';
  end if;
  target := internal.bot_owner_session(owner, p_session_number, p_session_id);
  if target.id is null then
    return null;
  end if;

  if chosen_slug is null then
    select artifact.stage_slug into chosen_slug from public.session_artifacts artifact
    where (artifact.workspace_id, artifact.session_id) = (target.workspace_id, target.id)
    order by (artifact.id = target.current_artifact_id) desc nulls last,
      (artifact.stage_id = target.current_stage_id) desc nulls last,
      artifact.created_at desc, artifact.version desc, artifact.id desc
    limit 1;
  end if;

  select artifact.* into chosen from public.session_artifacts artifact
  where (artifact.workspace_id, artifact.session_id, artifact.stage_slug) = (target.workspace_id, target.id, chosen_slug)
    and (p_version is null or artifact.version = p_version)
  order by artifact.version desc, artifact.created_at desc, artifact.id desc
  limit 1;

  with execution_stages as materialized (
    select stage.id, stage.slug, stage.name, stage.position from internal.session_execution_stages(target) stage
  ), grouped as (
    select artifact.stage_slug, count(*) as version_count, max(artifact.version) as latest_version,
      max(artifact.created_at) as latest_at,
      (array_agg(artifact.stage_id order by artifact.version desc, artifact.created_at desc))[1] as stage_id
    from public.session_artifacts artifact
    where (artifact.workspace_id, artifact.session_id) = (target.workspace_id, target.id)
    group by artifact.stage_slug
  ), named as (
    select grouped.*, stage.name, stage.position,
      row_number() over (order by stage.position nulls last, grouped.latest_at, grouped.stage_slug) as rn
    from grouped
    left join lateral (
      select candidate.name, candidate.position from execution_stages candidate
      where candidate.id = grouped.stage_id or (grouped.stage_id is null and candidate.slug = grouped.stage_slug)
      order by (candidate.id = grouped.stage_id) desc nulls last
      limit 1
    ) stage on true
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'slug', left(named.stage_slug, 60),
      'name', left(coalesce(named.name, named.stage_slug), 80),
      'versions', named.version_count,
      'latest_version', named.latest_version,
      'latest_created_at', named.latest_at
    ) order by named.rn) filter (where named.rn <= 10), '[]'::jsonb),
    coalesce(bool_or(named.rn > 10), false)
  into stage_list, stages_more
  from named;

  with listed as (
    select artifact.id, artifact.version, artifact.created_at,
      row_number() over (order by artifact.version desc, artifact.created_at desc, artifact.id desc) as rn
    from public.session_artifacts artifact
    where (artifact.workspace_id, artifact.session_id, artifact.stage_slug) = (target.workspace_id, target.id, chosen_slug)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'version', listed.version,
      'created_at', listed.created_at,
      'decision', internal.bot_artifact_decision(target, listed.id)
    ) order by listed.rn) filter (where listed.rn <= 10), '[]'::jsonb),
    coalesce(bool_or(listed.rn > 10), false)
  into version_list, versions_more
  from listed;

  if chosen.id is not null then
    full_body := case jsonb_typeof(chosen.artifact_json)
      when 'string' then chosen.artifact_json #>> '{}'
      else jsonb_pretty(chosen.artifact_json) end;
    body := internal.bot_fit_json_text(full_body, 6500);
    select stage.name into stage_name from internal.session_execution_stages(target) stage
    where stage.id = chosen.stage_id or (chosen.stage_id is null and stage.slug = chosen.stage_slug)
    order by (stage.id = chosen.stage_id) desc nulls last
    limit 1;
  end if;

  return jsonb_build_object(
    'session', internal.bot_session_reference(target),
    'artifact', case when chosen.id is null then null else jsonb_build_object(
      'stage', jsonb_build_object('slug', left(chosen.stage_slug, 60),
        'name', left(coalesce(stage_name, chosen.stage_slug), 80)),
      'version', chosen.version,
      'created_at', chosen.created_at,
      'is_current', chosen.id = target.current_artifact_id,
      'decision', internal.bot_artifact_decision(target, chosen.id),
      'body_md', body,
      'body_chars', length(full_body),
      'truncated', length(body) < length(full_body)
    ) end,
    'stages', stage_list,
    'stages_has_more', stages_more,
    'versions', version_list,
    'versions_has_more', versions_more
  );
end;
$$;

revoke all on function public.get_bot_owner_artifact(uuid, uuid, uuid, integer, uuid, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.get_bot_owner_artifact(uuid, uuid, uuid, integer, uuid, text, integer)
  to service_role;

-- Read tool: a visible session's runs, newest first (at most 12, and fewer
-- when their JSON passes 9,000 characters), or null when the session is not
-- visible. Each run carries its page path, stage, status, times, the
-- job's repair flag and trigger, the terminal failure classification the run
-- view shows (agent_run_messages kind run_failure, only an allowlisted
-- {version: 1, category, code}; never worker diagnostics or job errors), and
-- usage with its provenance; unavailable usage stays null. `totals` covers
-- every matching run: known costs and tokens are summed (null when none is
-- known) and runs without a recorded value are counted.
create function public.list_bot_owner_session_runs(
  p_turn_id uuid,
  p_attempt_id uuid,
  p_lease_id uuid,
  p_session_number integer default null,
  p_session_id uuid default null,
  p_stage_slug text default null,
  p_limit integer default 10
) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  owner public.workspace_members;
  target public.sessions;
  stage_filter text := nullif(btrim(left(p_stage_slug, 200)), '');
  row_limit integer := least(greatest(coalesce(p_limit, 10), 1), 12);
  workspace_slug text;
  run_list jsonb;
  more boolean;
  totals jsonb;
begin
  owner := internal.bot_turn_owner(p_turn_id, p_attempt_id, p_lease_id);
  target := internal.bot_owner_session(owner, p_session_number, p_session_id);
  if target.id is null then
    return null;
  end if;
  select w.slug into strict workspace_slug from public.workspaces w where w.id = target.workspace_id;

  select jsonb_build_object(
    'runs', count(*),
    'cost_usd', sum(run.total_cost_usd),
    'runs_without_cost', count(*) filter (where run.total_cost_usd is null),
    'input_tokens', sum(run.input_tokens),
    'output_tokens', sum(run.output_tokens),
    'runs_without_tokens', count(*) filter (where run.input_tokens is null or run.output_tokens is null)
  ) into totals
  from public.agent_runs run
  where (run.workspace_id, run.session_id) = (target.workspace_id, target.id)
    and (stage_filter is null or run.stage_slug = stage_filter);

  with page as (
    select run.*, row_number() over (order by run.created_at desc, run.id desc) as rn
    from public.agent_runs run
    where (run.workspace_id, run.session_id) = (target.workspace_id, target.id)
      and (stage_filter is null or run.stage_slug = stage_filter)
    order by run.created_at desc, run.id desc
    limit row_limit + 1
  ), shaped as (
    select page.rn, jsonb_build_object(
      'path', '/w/' || workspace_slug || '/runs/' || page.id,
      'stage', jsonb_build_object('slug', left(page.stage_slug, 60), 'name', left(page.stage_name, 80)),
      'status', page.status,
      'attempt', page.attempt_count,
      'is_repair', job.is_repair,
      'trigger', job.trigger_type,
      'model', left(page.model_provider || '/' || page.model_name, 80),
      'created_at', page.created_at,
      'started_at', page.started_at,
      'finished_at', page.finished_at,
      'duration_seconds', case when page.started_at is not null and page.finished_at is not null
        then round(extract(epoch from page.finished_at - page.started_at)) end,
      'failure', failure.value,
      'usage', jsonb_build_object(
        'input_tokens', page.input_tokens,
        'output_tokens', page.output_tokens,
        'token_provenance', page.token_provenance,
        'cost_usd', page.total_cost_usd,
        'cost_provenance', page.cost_provenance,
        'unavailable_reason', page.usage_unavailable_reason
      )
    ) as item
    from page
    left join public.agent_jobs job on (job.id, job.workspace_id, job.session_id) =
      (page.agent_job_id, page.workspace_id, page.session_id)
    left join lateral (
      select jsonb_build_object('code', parsed.value->>'code', 'category', parsed.value->>'category') as value
      from public.agent_run_messages message
      cross join lateral (
        select case when pg_catalog.pg_input_is_valid(message.message_md, 'jsonb')
          then message.message_md::jsonb end as value
      ) parsed
      where (message.workspace_id, message.agent_run_id) = (page.workspace_id, page.id)
        and message.kind = 'run_failure'
        and jsonb_typeof(parsed.value) = 'object'
        and parsed.value->'version' = '1'::jsonb
        and parsed.value->>'code' in ('credentials', 'sandbox_configuration', 'repository_configuration',
          'agent_configuration', 'agent_exit', 'agent_incomplete', 'timeout', 'budget', 'publication', 'unknown')
        and parsed.value->>'category' in ('configuration', 'agent_exit', 'timeout', 'budget', 'publication', 'unknown')
      order by message.created_at desc, message.id desc
      limit 1
    ) failure on true
    where page.rn <= row_limit
  ), budgeted as (
    select shaped.*, sum(length(shaped.item::text)) over (order by shaped.rn) as running from shaped
  )
  select coalesce(jsonb_agg(budgeted.item order by budgeted.rn)
      filter (where budgeted.rn = 1 or budgeted.running <= 9000), '[]'::jsonb),
    coalesce(bool_or(budgeted.rn > 1 and budgeted.running > 9000), false)
      or exists (select 1 from page where page.rn > row_limit)
  into run_list, more
  from budgeted;

  return jsonb_build_object(
    'session', internal.bot_session_reference(target) || jsonb_build_object(
      'status', target.phase_status,
      'execution_exhaustion_code', target.execution_exhaustion_code
    ),
    'runs', run_list,
    'has_more', more,
    'totals', totals
  );
end;
$$;

revoke all on function public.list_bot_owner_session_runs(uuid, uuid, uuid, integer, uuid, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.list_bot_owner_session_runs(uuid, uuid, uuid, integer, uuid, text, integer)
  to service_role;

-- Read tool: a visible session's conversation (session_conversation_messages,
-- what the session page's conversation reads), newest last, or null when the
-- session is not visible. At most p_limit (1-25, default 15) messages before
-- p_before_sequence; each body is cut to 1,200 characters, and the oldest of
-- the page are dropped once the messages' JSON passes 6,500 characters (the
-- newest message is always kept). has_more reports older messages. Also the
-- session's clarification questions, pending first, at most 4, with the
-- question and answer cut to 300 characters.
create function public.get_bot_owner_session_conversation(
  p_turn_id uuid,
  p_attempt_id uuid,
  p_lease_id uuid,
  p_session_number integer default null,
  p_session_id uuid default null,
  p_limit integer default 15,
  p_before_sequence integer default null
) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  owner public.workspace_members;
  target public.sessions;
  row_limit integer := least(greatest(coalesce(p_limit, 15), 1), 25);
  message_list jsonb;
  more boolean;
  question_list jsonb;
  questions_more boolean;
begin
  owner := internal.bot_turn_owner(p_turn_id, p_attempt_id, p_lease_id);
  target := internal.bot_owner_session(owner, p_session_number, p_session_id);
  if target.id is null then
    return null;
  end if;

  with recent as (
    select message.*, row_number() over (order by message.sequence desc) as rn
    from public.session_conversation_messages message
    where (message.workspace_id, message.factory_id, message.session_id) =
      (target.workspace_id, target.factory_id, target.id)
      and (p_before_sequence is null or message.sequence < p_before_sequence)
    order by message.sequence desc
    limit row_limit + 1
  ), shaped as (
    select recent.rn, recent.sequence, jsonb_build_object(
      'sequence', recent.sequence,
      'at', recent.created_at,
      'kind', recent.kind,
      'author', recent.author_kind,
      'author_label', left(recent.author_label, 60),
      'body_md', left(recent.body_md, 1200),
      'truncated', recent.body_truncated or length(recent.body_md) > 1200
    ) as item
    from recent where recent.rn <= row_limit
  ), budgeted as (
    select shaped.*, sum(length(shaped.item::text)) over (order by shaped.rn) as running
    from shaped
  )
  select coalesce(jsonb_agg(budgeted.item order by budgeted.sequence)
      filter (where budgeted.rn = 1 or budgeted.running <= 6500), '[]'::jsonb),
    coalesce(bool_or(budgeted.rn > 1 and budgeted.running > 6500), false)
      or exists (select 1 from recent where recent.rn > row_limit)
  into message_list, more
  from budgeted;

  with questions as (
    select question.*, row_number() over (
      order by (question.status = 'pending') desc, question.created_at desc, question.id desc) as rn
    from public.session_specification_clarifications question
    where (question.workspace_id, question.factory_id, question.session_id) =
      (target.workspace_id, target.factory_id, target.id)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'status', questions.status,
      'question', left(questions.question, 300),
      'answer', left(questions.answer_text, 300),
      'artifact_version', questions.artifact_version,
      'asked_at', questions.created_at,
      'answered_at', questions.answered_at
    ) order by questions.rn) filter (where questions.rn <= 4), '[]'::jsonb),
    coalesce(bool_or(questions.rn > 4), false)
  into question_list, questions_more
  from questions;

  return jsonb_build_object(
    'session', internal.bot_session_reference(target),
    'messages', message_list,
    'has_more', more,
    'clarifications', question_list,
    'clarifications_has_more', questions_more
  );
end;
$$;

revoke all on function public.get_bot_owner_session_conversation(uuid, uuid, uuid, integer, uuid, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.get_bot_owner_session_conversation(uuid, uuid, uuid, integer, uuid, integer, integer)
  to service_role;
