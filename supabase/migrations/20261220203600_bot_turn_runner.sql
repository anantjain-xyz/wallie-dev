-- Migration: bot turn runner
--
-- Worker RPCs for running a bot turn (docs/architecture/bots.md). The worker
-- has no auth.uid(), so the bot reads as its owner through service-role RPCs
-- fenced by the live turn lease:
--
-- 1. `internal.member_can_access_factory(workspace, factory, member)`: the
--    human branches of `internal.can_access_factory`, for a named member
--    instead of auth.uid(). Keep the two in step; pgTAP compares them.
-- 2. `internal.bot_turn_owner(turn, attempt, lease)`: the fence. Raises PT409
--    when the caller no longer holds the lease, and 42501 when the bot is
--    archived, its owner is no longer an active human member, or the workspace
--    is being deleted. The actor is always the bot's owner; no caller passes a
--    member id.
-- 3. `public.begin_bot_turn`: the bot's context and the workspace's own
--    OpenRouter key (workspace secret `OPENROUTER_API_KEY`, still encrypted).
--    There is no platform-key fallback.
-- 4. `public.list_bot_owner_sessions` and `public.get_bot_owner_session`: the
--    first read tools, bounded, returning only sessions the owner could read
--    through RLS (production sessions in factories the owner can access).

set lock_timeout = '5s';

-- True when the member is an active human member of the factory's workspace,
-- the workspace is not being deleted, and the member is a workspace owner or
-- admin or holds an unrevoked grant on the factory. These are the human
-- branches of internal.can_access_factory with the member named explicitly;
-- there is no service-role branch.
create function internal.member_can_access_factory(p_workspace_id uuid, p_factory_id uuid, p_member_id uuid)
returns boolean
    language sql stable
    set search_path to ''
    as $$
  select coalesce(exists (
    select 1
    from public.factories factory
    join public.workspaces workspace on workspace.id = factory.workspace_id
    join public.workspace_members member on member.workspace_id = factory.workspace_id
    where (factory.workspace_id, factory.id) = (p_workspace_id, p_factory_id)
      and workspace.deletion_requested_at is null
      and member.id = p_member_id
      and member.kind = 'human'
      and member.is_active
      and (
        member.role in ('owner', 'admin')
        or exists (
          select 1 from public.factory_members grant_row
          where (grant_row.workspace_id, grant_row.factory_id, grant_row.member_id) =
            (factory.workspace_id, factory.id, member.id)
            and grant_row.revoked_at is null
        )
      )
  ), false)
$$;

comment on function internal.member_can_access_factory(uuid, uuid, uuid) is
  'The human branches of internal.can_access_factory for a named member. Used by service-role RPCs that act as a member; keep in step with can_access_factory.';

revoke all on function internal.member_can_access_factory(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

-- The fence for bot turn reads. Returns the bot's owner when the caller holds
-- the turn's current lease and the owner may still act. PT409: the lease is no
-- longer held, so the worker stops. 42501: the bot was archived, its owner is
-- no longer an active human member, or the workspace is being deleted; the
-- worker then heartbeats, which cancels the turn.
create function internal.bot_turn_owner(p_turn_id uuid, p_attempt_id uuid, p_lease_id uuid)
returns public.workspace_members
    language plpgsql
    set search_path to ''
    as $$
declare
  turn public.bot_turns;
  owner public.workspace_members;
begin
  select t.* into turn from public.bot_turns t
  where (t.id, t.attempt_id, t.lease_id) = (p_turn_id, p_attempt_id, p_lease_id)
    and t.status = 'running' and t.lease_expires_at > clock_timestamp();
  if not found then
    raise exception 'Bot turn lease is no longer held.' using errcode = 'PT409';
  end if;
  select member.* into owner from public.bots bot
  join public.workspace_members member on member.id = bot.owner_member_id
    and member.workspace_id = bot.workspace_id and member.kind = 'human' and member.is_active
  join public.workspaces workspace on workspace.id = bot.workspace_id and workspace.deletion_requested_at is null
  where bot.id = turn.bot_id and bot.workspace_id = turn.workspace_id and bot.status = 'active';
  if not found then
    raise exception 'The bot''s owner no longer has access.' using errcode = '42501';
  end if;
  return owner;
end;
$$;

revoke all on function internal.bot_turn_owner(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- The state a read tool reports for a session: `failed` when the latest run
-- errored, `in_progress` for a rejected session whose rerun is active,
-- otherwise the phase status. The same derivation as get_session_list_page.
create function internal.bot_session_display_status(
  p_phase_status public.pipeline_phase_status,
  p_latest_run_status public.agent_run_status
) returns text
    language sql immutable
    set search_path to ''
    as $$
  select case
    when p_latest_run_status = 'error' then 'failed'
    when p_phase_status = 'rejected' and p_latest_run_status in ('queued', 'started', 'running') then 'in_progress'
    else p_phase_status::text
  end
$$;

revoke all on function internal.bot_session_display_status(public.pipeline_phase_status, public.agent_run_status)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Worker RPCs (service role only)
-- ---------------------------------------------------------------------------

-- Starts an attempt's work: returns the bot's context and the workspace's
-- OpenRouter key as stored (encrypted), or a null key when the workspace has
-- none. Returns null when the caller no longer holds the lease. When the
-- owner's access was revoked, the turn is canceled (as heartbeat does) and
-- null is returned.
create function public.begin_bot_turn(p_turn_id uuid, p_attempt_id uuid, p_lease_id uuid)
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
    'deadline_at', turn.deadline_at
  );
end;
$$;

revoke all on function public.begin_bot_turn(uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.begin_bot_turn(uuid, uuid, uuid) to service_role;

-- Read tool: the owner's sessions, most recently updated first (an exact
-- #number match first). Visibility is the owner's RLS visibility: production
-- sessions of the bot's workspace in factories the owner can access. Filters:
-- display status (internal.bot_session_display_status), text or #number
-- search (as get_session_list_page), factory slug, and archived sessions
-- (excluded unless asked). At most 25 rows; has_more reports a further match.
create function public.list_bot_owner_sessions(
  p_turn_id uuid,
  p_attempt_id uuid,
  p_lease_id uuid,
  p_status text default null,
  p_search text default null,
  p_factory_slug text default null,
  p_include_archived boolean default false,
  p_limit integer default 10
) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $_$
declare
  owner public.workspace_members;
  workspace_slug text;
  factory_ids uuid[];
  row_limit integer := least(greatest(coalesce(p_limit, 10), 1), 25);
  search_raw text := nullif(btrim(left(coalesce(p_search, ''), 200), E' \t\r\n'), '');
  search_digits text;
  search_number integer;
  search_query tsquery;
  search_like text;
  page_rows jsonb;
  more boolean;
begin
  owner := internal.bot_turn_owner(p_turn_id, p_attempt_id, p_lease_id);
  if p_status is not null and p_status not in ('in_progress', 'awaiting_review', 'approved', 'rejected', 'failed') then
    raise exception 'Unknown session status filter.' using errcode = '22023';
  end if;

  if search_raw ~ '^#?[0-9]+$' then
    search_digits := ltrim(ltrim(search_raw, '#'), '0');
    -- Bound the cast first: large input stays text search.
    if length(search_digits) between 1 and 10 then
      if search_digits::bigint <= 2147483647 then
        search_number := search_digits::integer;
        search_raw := search_digits;
      end if;
    end if;
  end if;
  if search_raw is not null then
    search_query := websearch_to_tsquery('simple', search_raw);
    search_like := '%' || replace(replace(replace(lower(search_raw), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  select w.slug into strict workspace_slug from public.workspaces w where w.id = owner.workspace_id;
  select coalesce(array_agg(f.id), '{}'::uuid[]) into factory_ids
  from public.factories f
  where f.workspace_id = owner.workspace_id
    and (p_factory_slug is null or f.slug = p_factory_slug)
    and internal.member_can_access_factory(f.workspace_id, f.id, owner.id);

  with matching as (
    select s.id, s.workspace_id, s.factory_id, s.number, s.title, s.phase_status, s.current_stage_id,
      s.archived_at, s.linear_issue_id, s.updated_at,
      coalesce(s.number = search_number, false) as exact_number,
      latest.status as latest_run_status,
      internal.bot_session_display_status(s.phase_status, latest.status) as display_status
    from public.sessions s
    left join lateral (
      select run.status from public.agent_runs run
      where run.workspace_id = s.workspace_id and run.session_id = s.id
      order by run.created_at desc, run.id desc
      limit 1
    ) latest on true
    where s.workspace_id = owner.workspace_id
      and s.factory_id = any(factory_ids)
      and s.execution_purpose = 'production'
      and (coalesce(p_include_archived, false) or s.archived_at is null)
      and (
        search_raw is null
        or s.number = search_number
        or s.search_document @@ search_query
        or s.search_text like search_like escape '\'
      )
  ), page as (
    select matching.*, row_number() over (
      order by matching.exact_number desc, matching.updated_at desc, matching.id desc) as rn
    from matching
    where p_status is null or matching.display_status = p_status
    order by matching.exact_number desc, matching.updated_at desc, matching.id desc
    limit row_limit + 1
  )
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'id', page.id,
      'number', page.number,
      'title', left(page.title, 200),
      'path', '/w/' || workspace_slug || '/sessions/' || page.number,
      'factory', jsonb_build_object('slug', f.slug, 'name', f.name),
      'stage', case when stage.id is null then null
        else jsonb_build_object('slug', stage.slug, 'name', stage.name, 'position', stage.position) end,
      'phase_status', page.phase_status,
      'status', page.display_status,
      'latest_run_status', page.latest_run_status,
      'archived', page.archived_at is not null,
      'linear_issue_id', page.linear_issue_id,
      'pull_request', pr.pull_request,
      'updated_at', page.updated_at
    ) order by page.rn) filter (where page.rn <= row_limit), '[]'::jsonb),
    coalesce(bool_or(page.rn > row_limit), false)
  into page_rows, more
  from page
  join public.factories f on f.id = page.factory_id and f.workspace_id = page.workspace_id
  left join public.pipeline_stages stage on stage.id = page.current_stage_id
  left join lateral (
    select jsonb_build_object(
      'url', spr.pull_request_url, 'number', spr.pull_request_number,
      'state', spr.pull_request_state, 'is_draft', spr.is_draft
    ) as pull_request
    from public.session_pull_requests spr
    left join public.github_repositories repo on repo.id = spr.github_repository_id
      and repo.workspace_id = spr.workspace_id and repo.factory_id = page.factory_id
    where spr.workspace_id = page.workspace_id and spr.session_id = page.id
      and (spr.github_repository_id is null or repo.id is not null)
    order by spr.created_at desc, spr.id desc
    limit 1
  ) pr on true;

  return jsonb_build_object('sessions', page_rows, 'has_more', more);
end;
$_$;

revoke all on function public.list_bot_owner_sessions(uuid, uuid, uuid, text, text, text, boolean, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.list_bot_owner_sessions(uuid, uuid, uuid, text, text, text, boolean, integer)
  to service_role;

-- Read tool: one of the owner's sessions by number or id, or null when the
-- owner could not read it (missing, another workspace, a benchmark session,
-- or a factory the owner cannot access). Bounded: a prompt excerpt, at most 5
-- pull requests, and the latest run.
create function public.get_bot_owner_session(
  p_turn_id uuid,
  p_attempt_id uuid,
  p_lease_id uuid,
  p_session_number integer default null,
  p_session_id uuid default null
) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  owner public.workspace_members;
  target public.sessions;
  workspace_slug text;
  target_factory public.factories;
  current_stage public.pipeline_stages;
  latest public.agent_runs;
  repository_full_name text;
  pull_requests jsonb;
begin
  owner := internal.bot_turn_owner(p_turn_id, p_attempt_id, p_lease_id);
  if (p_session_number is null) = (p_session_id is null) then
    raise exception 'Name the session by number or by id.' using errcode = '22023';
  end if;

  select s.* into target from public.sessions s
  where s.workspace_id = owner.workspace_id
    and s.execution_purpose = 'production'
    and (s.number = p_session_number or s.id = p_session_id);
  if not found or not internal.member_can_access_factory(target.workspace_id, target.factory_id, owner.id) then
    return null;
  end if;

  select w.slug into strict workspace_slug from public.workspaces w where w.id = target.workspace_id;
  select f.* into strict target_factory from public.factories f
  where (f.workspace_id, f.id) = (target.workspace_id, target.factory_id);
  select ps.* into current_stage from public.pipeline_stages ps where ps.id = target.current_stage_id;
  select run.* into latest from public.agent_runs run
  where run.workspace_id = target.workspace_id and run.session_id = target.id
  order by run.created_at desc, run.id desc limit 1;
  select repo.full_name into repository_full_name from public.github_repositories repo
  where (repo.id, repo.workspace_id, repo.factory_id) = (target.github_repository_id, target.workspace_id, target.factory_id);

  select coalesce(jsonb_agg(item.pull_request order by item.created_at desc, item.id desc), '[]'::jsonb)
  into pull_requests
  from (
    select spr.id, spr.created_at, jsonb_build_object(
      'url', spr.pull_request_url, 'number', spr.pull_request_number, 'state', spr.pull_request_state,
      'is_draft', spr.is_draft, 'branch', left(spr.branch_name, 200), 'repository', repo.full_name
    ) as pull_request
    from public.session_pull_requests spr
    left join public.github_repositories repo on repo.id = spr.github_repository_id
      and repo.workspace_id = spr.workspace_id and repo.factory_id = target.factory_id
    where spr.workspace_id = target.workspace_id and spr.session_id = target.id
      and (spr.github_repository_id is null or repo.id is not null)
    order by spr.created_at desc, spr.id desc
    limit 5
  ) item;

  return jsonb_build_object(
    'id', target.id,
    'number', target.number,
    'title', left(target.title, 200),
    'path', '/w/' || workspace_slug || '/sessions/' || target.number,
    'factory', jsonb_build_object('slug', target_factory.slug, 'name', target_factory.name,
      'status', target_factory.status),
    'repository', repository_full_name,
    'stage', case when current_stage.id is null then null
      else jsonb_build_object('slug', current_stage.slug, 'name', current_stage.name,
        'position', current_stage.position) end,
    'phase_status', target.phase_status,
    'status', internal.bot_session_display_status(target.phase_status, latest.status),
    'review', jsonb_build_object(
      'awaiting_review', target.phase_status = 'awaiting_review',
      'artifact_version', target.current_artifact_version,
      'rejection_count', target.rejection_count
    ),
    'latest_run', case when latest.id is null then null else jsonb_build_object(
      'status', latest.status, 'stage_slug', latest.stage_slug, 'stage_name', latest.stage_name,
      'run_type', latest.run_type, 'created_at', latest.created_at, 'started_at', latest.started_at,
      'finished_at', latest.finished_at
    ) end,
    'execution_exhaustion_code', target.execution_exhaustion_code,
    'pull_requests', pull_requests,
    'linear_issue', case when target.linear_issue_id is null then null
      else jsonb_build_object('id', target.linear_issue_id, 'url', target.linear_issue_url) end,
    'prompt_excerpt', left(target.prompt_md, 1500),
    'archived_at', target.archived_at,
    'created_at', target.created_at,
    'updated_at', target.updated_at
  );
end;
$$;

revoke all on function public.get_bot_owner_session(uuid, uuid, uuid, integer, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.get_bot_owner_session(uuid, uuid, uuid, integer, uuid) to service_role;
