begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
-- Migration 20261220181700_member_read_latency changed how three member reads are computed,
-- not what they return. Each identity below reads through the new definitions and
-- through verbatim copies of the previous ones, and the results must be identical, in
-- order, for every case. Explicit expectations pin what each identity can see.
set local request.jwt.claim.role = 'service_role';

-- Fixture identities ----------------------------------------------------------------
create function pg_temp.tid(category integer, slot integer default 1) returns uuid
language sql immutable as $$
  select ('1a7e0000-' || lpad(category::text, 4, '0') || '-4000-8000-' || lpad(slot::text, 12, '0'))::uuid;
$$;

-- Users (category 0): 1 owner, 2 admin, 3 default-factory member, 4 revoked factory
-- member, 5 inactive member, 6 no membership, 7 other-workspace owner,
-- 8 sibling-factory-only member.
insert into auth.users(id, email)
select pg_temp.tid(0, slot), 'member-read-latency-' || slot || '@example.test' from generate_series(1, 8) slot;

insert into public.workspaces(id, slug, name) values
  (pg_temp.tid(1, 1), 'member-read-latency', 'Member read latency'),
  (pg_temp.tid(1, 2), 'member-read-latency-other', 'Member read latency other');
insert into public.factories(id, workspace_id, name, slug, is_default) values
  (pg_temp.tid(2, 2), pg_temp.tid(1, 1), 'Sibling factory', 'latency-sibling', false);
-- Factory slots: 1 main default, 2 main sibling, 3 other workspace default.
create temp table fixture_factories as
select 1 as slot, id, workspace_id from public.factories where workspace_id = pg_temp.tid(1, 1) and is_default
union all select 2, pg_temp.tid(2, 2), pg_temp.tid(1, 1)
union all select 3, id, workspace_id from public.factories where workspace_id = pg_temp.tid(1, 2) and is_default;
grant select on fixture_factories to authenticated;

-- Members (category 3). Active human members inherit the default factory.
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.tid(3, 1), pg_temp.tid(1, 1), pg_temp.tid(0, 1), 'human', 'owner'),
  (pg_temp.tid(3, 2), pg_temp.tid(1, 1), pg_temp.tid(0, 2), 'human', 'admin'),
  (pg_temp.tid(3, 3), pg_temp.tid(1, 1), pg_temp.tid(0, 3), 'human', 'member'),
  (pg_temp.tid(3, 4), pg_temp.tid(1, 1), pg_temp.tid(0, 4), 'human', 'member'),
  (pg_temp.tid(3, 5), pg_temp.tid(1, 1), pg_temp.tid(0, 5), 'human', 'member'),
  (pg_temp.tid(3, 7), pg_temp.tid(1, 2), pg_temp.tid(0, 7), 'human', 'owner'),
  (pg_temp.tid(3, 8), pg_temp.tid(1, 1), pg_temp.tid(0, 8), 'human', 'member');
update public.factory_members set revoked_at = clock_timestamp(), revoked_by_member_id = pg_temp.tid(3, 1),
  revoke_reason = 'Member read latency fixture'
where member_id in (pg_temp.tid(3, 4), pg_temp.tid(3, 8)) and revoked_at is null;
insert into public.factory_members(workspace_id, factory_id, member_id, role, granted_by_member_id)
values (pg_temp.tid(1, 1), pg_temp.tid(2, 2), pg_temp.tid(3, 8), 'member', pg_temp.tid(3, 1));

-- Pipelines (category 4) and stages (category 5): plan (10 * factory + 1) and build (10 * factory + 2).
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.tid(4, slot), workspace_id, id, 'Latency ' || slot, slot <> 2 from fixture_factories;
insert into public.pipeline_stages(id, workspace_id, pipeline_id, slug, name, position, prompt_template_md)
select pg_temp.tid(5, factory.slot * 10 + stage.position), factory.workspace_id, pg_temp.tid(4, factory.slot),
  stage.slug, stage.name, stage.position, stage.name
from fixture_factories factory
cross join (values (1, 'plan', 'Plan'), (2, 'build', 'Build')) stage(position, slug, name);

-- Repositories (category 9): 1 in the default factory, 2 in the sibling factory.
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type,
  target_name, permissions)
values (pg_temp.tid(8, 1), pg_temp.tid(1, 1), 1741, 'https://github.com/settings/installations/1741', 1740,
  'Organization', 'Fixture', '{}');
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id, name, full_name,
  private, html_url, default_branch)
select pg_temp.tid(9, repository.slot), pg_temp.tid(1, 1), factory.id, pg_temp.tid(8, 1), 17410 + repository.slot,
  'repo-' || repository.slot, 'fixture/repo-' || repository.slot, true,
  'https://github.com/fixture/repo-' || repository.slot, 'main'
from (values (1, 1), (2, 2)) repository(slot, factory_slot)
join fixture_factories factory on factory.slot = repository.factory_slot;

-- Sessions (category 6). Session 5 is a benchmark trial in the default factory.
create temp table fixture_sessions(slot integer primary key, factory_slot integer, number integer, title text,
  phase text, stage_position integer, archived boolean, age_hours integer, purpose text, repository_slot integer);
insert into fixture_sessions values
  (1, 1, 1, 'Alpha login fix', 'awaiting_review', 1, false, 1, 'production', 1),
  (2, 1, 2, 'Beta search speed', 'in_progress', 2, false, 2, 'production', null),
  (3, 1, 3, 'Gamma export', 'approved', 2, true, 3, 'production', null),
  (4, 1, 4, 'Delta retry', 'rejected', 1, false, 4, 'production', null),
  (5, 1, -1, 'Benchmark trial', 'in_progress', 1, false, 5, 'benchmark', null),
  (6, 2, 6, 'Epsilon sibling', 'awaiting_review', 1, false, 6, 'production', 2),
  (7, 3, 1, 'Foreign session', 'in_progress', 1, false, 7, 'production', null);
grant select on fixture_sessions to authenticated;
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id,
  phase_status, execution_purpose, archived_at, created_at, updated_at, github_repository_id, linear_issue_id)
select pg_temp.tid(6, session.slot), factory.workspace_id, factory.id, session.number, session.title, 'Prompt',
  pg_temp.tid(4, session.factory_slot), pg_temp.tid(5, session.factory_slot * 10 + session.stage_position),
  -- Review sessions start in progress and enter review once their artifact exists.
  (case when session.phase = 'awaiting_review' then 'in_progress' else session.phase end)::public.pipeline_phase_status,
  session.purpose,
  case when session.archived then '2026-06-01T00:00:00Z'::timestamptz end,
  '2026-06-01T00:00:00Z'::timestamptz - make_interval(hours => 10 + session.age_hours),
  '2026-06-02T00:00:00Z'::timestamptz - make_interval(hours => session.age_hours),
  pg_temp.tid(9, session.repository_slot),
  case when session.purpose = 'production' then 'LAT-' || session.slot end
from fixture_sessions session join fixture_factories factory on factory.slot = session.factory_slot;
-- Artifacts (category 12): a session in review names its artifact
-- (zz_enforce_session_review_artifact_*). Replica mode keeps updated_at as fixed above.
insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
select pg_temp.tid(12, session.slot), factory.workspace_id, pg_temp.tid(6, session.slot),
  pg_temp.tid(5, session.factory_slot * 10 + session.stage_position),
  case session.stage_position when 1 then 'plan' else 'build' end, 1, to_jsonb(session.title)
from fixture_sessions session join fixture_factories factory on factory.slot = session.factory_slot
where session.phase = 'awaiting_review';
set local session_replication_role = replica;
update public.sessions target set phase_status = 'awaiting_review', current_artifact_id = pg_temp.tid(12, session.slot)
from fixture_sessions session
where session.phase = 'awaiting_review' and target.id = pg_temp.tid(6, session.slot);
set local session_replication_role = origin;

-- Runs (category 7). Runs 6 and 13 share a timestamp, so pages break the tie by id; run 10
-- has two later runs in its stage, so its newer run must be the earliest of them.
create temp table fixture_runs(slot integer primary key, session_slot integer, stage_position integer, status text,
  minute integer, provider text);
insert into fixture_runs values
  (1, 1, 1, 'success', 1, 'codex'), (2, 1, 1, 'error', 2, 'opencode'),
  (3, 2, 1, 'success', 3, 'codex'), (4, 2, 2, 'running', 4, 'codex'),
  (5, 3, 1, 'success', 5, 'opencode'), (6, 3, 2, 'success', 6, 'codex'),
  (7, 4, 1, 'error', 7, 'codex'), (8, 4, 1, 'queued', 8, 'opencode'),
  (9, 5, 1, 'success', 9, 'codex'), (10, 6, 1, 'canceled', 10, 'codex'),
  (11, 6, 1, 'success', 11, 'opencode'), (12, 7, 1, 'success', 12, 'codex'),
  (13, 3, 2, 'canceled', 6, 'codex'), (14, 6, 1, 'success', 13, 'codex');
grant select on fixture_runs to authenticated;
insert into public.agent_runs(id, workspace_id, session_id, stage_id, stage_slug, stage_name, model_provider,
  model_name, run_type, status, created_at, attempt_count)
select pg_temp.tid(7, run.slot), factory.workspace_id, pg_temp.tid(6, run.session_slot),
  pg_temp.tid(5, session.factory_slot * 10 + run.stage_position),
  case run.stage_position when 1 then 'plan' else 'build' end, case run.stage_position when 1 then 'Plan' else 'Build' end,
  run.provider, 'fixture-model', 'project', run.status::public.agent_run_status,
  '2026-06-03T00:00:00Z'::timestamptz + make_interval(mins => run.minute), 1
from fixture_runs run
join fixture_sessions session on session.slot = run.session_slot
join fixture_factories factory on factory.slot = session.factory_slot;

-- Transcript metadata: run 1 complete, run 2 interrupted with a failure receipt, run 5
-- expired (its events stay hidden), run 7 an unreadable receipt.
insert into public.agent_run_events(agent_run_id, workspace_id, attempt_count, sequence, kind, payload)
select pg_temp.tid(7, event.run_slot), pg_temp.tid(1, 1), 1, event.sequence, event.kind, event.payload::jsonb
from (values (1, 1, 'text', '{"text":"one"}'), (1, 2, 'capture_end', '{"status":"complete"}'),
  (2, 1, 'capture_end', '{"status":"interrupted"}'), (5, 1, 'text', '{"text":"expired"}'),
  (5, 2, 'capture_end', '{"status":"complete"}'), (11, 1, 'text', '{"text":"sibling"}')
) event(run_slot, sequence, kind, payload);
insert into public.agent_run_messages(workspace_id, agent_run_id, kind, message_md) values
  (pg_temp.tid(1, 1), pg_temp.tid(7, 2), 'run_failure', '{"version":1,"category":"timeout","code":"timeout"}'),
  (pg_temp.tid(1, 1), pg_temp.tid(7, 7), 'run_failure', 'not a receipt');
insert into public.agent_run_transcript_expirations(run_id, workspace_id, expired_at)
values (pg_temp.tid(7, 5), pg_temp.tid(1, 1), '2026-06-04T00:00:00Z');

-- Pull requests (category 10): session 1 has one with its factory's repository and one
-- without a repository; session 6 one in the sibling repository; session 7 is foreign.
insert into public.session_pull_requests(id, workspace_id, session_id, branch_name, pull_request_number,
  pull_request_url, github_repository_id, created_at)
select pg_temp.tid(10, pr.slot), factory.workspace_id, pg_temp.tid(6, pr.session_slot), 'latency-' || pr.slot,
  pr.number, 'https://github.com/fixture/repo/pull/' || pr.number, pg_temp.tid(9, pr.repository_slot),
  '2026-06-05T00:00:00Z'::timestamptz + make_interval(mins => pr.slot)
from (values (1, 1, 11, 1), (2, 1, 12, null), (3, 6, 61, 2), (4, 7, 71, null)) pr(slot, session_slot, number, repository_slot)
join fixture_sessions session on session.slot = pr.session_slot
join fixture_factories factory on factory.slot = session.factory_slot;

-- User 5 is an inactive member: membership rows stay, access does not.
update public.workspace_members set is_active = false where id = pg_temp.tid(3, 5);

-- Previous definitions, kept verbatim as oracles ---------------------------------------
-- internal.can_access_session as defined before migration 20261220181700_member_read_latency.
create function pg_temp.previous_can_access_session(target_session_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.sessions session
    where session.id = target_session_id and session.execution_purpose = 'production'
      and internal.can_access_factory(session.workspace_id, session.factory_id)
  )
$$;

-- public.list_workspace_run_catalog from migration 20261126010045_run_catalog_stage_ordinals_and_prompt_pins.
create function pg_temp.previous_list_workspace_run_catalog(
  p_workspace_id uuid,
  p_before_created_at timestamptz default null,
  p_before_id uuid default null,
  p_session_id uuid default null,
  p_status public.agent_run_status default null,
  p_provider text default null,
  p_stage_id uuid default null,
  p_run_id uuid default null,
  p_limit integer default 20,
  p_factory_id uuid default null,
  p_agent_id uuid default null,
  p_agent_prompt_revision_id uuid default null
) returns table (
  run_id uuid,
  session_id uuid,
  session_number integer,
  session_title text,
  job_id uuid,
  attempt_count integer,
  stage_id uuid,
  stage_name text,
  model_provider text,
  model_name text,
  status public.agent_run_status,
  created_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  last_activity_at timestamptz,
  source_recovery_required boolean,
  has_events boolean,
  capture_ended boolean,
  capture_interrupted boolean,
  failure_receipt text,
  input_tokens bigint,
  output_tokens bigint,
  total_cost_usd numeric,
  token_provenance text,
  cost_provenance text,
  usage_finalized_at timestamptz,
  transcript_expired_at timestamptz,
  factory_id uuid,
  stage_ordinal integer,
  newer_run_id uuid
) language plpgsql stable security invoker set search_path = ''
  set plan_cache_mode = force_custom_plan as $$
begin
  if not exists(select 1 from public.workspaces w
    where w.id = p_workspace_id and w.deletion_requested_at is null) then
    raise exception 'Run catalog workspace is unavailable.' using errcode = 'P0002';
  end if;
  -- RLS applies independently to runs, sessions, messages and events. The
  -- bounded page is selected before any per-run transcript metadata lookup.
  return query
  with page as materialized (
    select r.id, r.session_id, s.number, left(s.title, 200) as title,
      r.agent_job_id, r.attempt_count, r.stage_id, left(r.stage_name, 128) as stage_name,
      left(r.model_provider, 64) as model_provider, left(r.model_name, 128) as model_name,
      r.status, r.created_at, r.started_at, r.finished_at, r.last_activity_at,
      r.source_recovery_required, r.input_tokens, r.output_tokens, r.total_cost_usd,
      r.token_provenance, r.cost_provenance, r.usage_finalized_at, s.factory_id
    from public.agent_runs r
    join public.sessions s on s.id = r.session_id and s.workspace_id = r.workspace_id
    where r.workspace_id = p_workspace_id
      and (p_factory_id is null or s.factory_id = p_factory_id)
      and (p_session_id is null or r.session_id = p_session_id)
      and (p_status is null or r.status = p_status)
      and (p_provider is null or r.model_provider = p_provider)
      and (p_stage_id is null or r.stage_id = p_stage_id)
      and (p_run_id is null or r.id = p_run_id)
      and (
        (p_agent_id is null and p_agent_prompt_revision_id is null)
        -- Legacy rows can have a synthetic default pin. Only a revision that
        -- existed at creation on a versioned execution is attributable here.
        or (
          r.agent_id = p_agent_id and r.agent_prompt_revision_id = p_agent_prompt_revision_id
          and s.execute_pinned_definition
          and exists (
            select 1 from public.factory_agent_prompt_revisions prompt
            where (prompt.workspace_id, prompt.factory_id, prompt.agent_id, prompt.id) =
              (r.workspace_id, s.factory_id, r.agent_id, r.agent_prompt_revision_id)
              and prompt.created_at <= r.created_at
          )
          and exists (
            select 1 from public.factory_definition_revisions definition
            where (definition.workspace_id, definition.factory_id, definition.id) =
              (s.workspace_id, s.factory_id, s.factory_definition_revision_id)
              and definition.definition_json::jsonb ? 'implementationAgent'
          )
        )
      )
      and ((p_before_created_at is null and p_before_id is null)
        or (p_before_created_at is not null and p_before_id is not null
          and (r.created_at, r.id) < (p_before_created_at, p_before_id)))
    order by r.created_at desc, r.id desc
    limit least(greatest(coalesce(p_limit, 20), 1), 51)
  )
  select p.id, p.session_id, p.number, p.title, p.agent_job_id, p.attempt_count,
    p.stage_id, p.stage_name, p.model_provider, p.model_name, p.status,
    p.created_at, p.started_at, p.finished_at, p.last_activity_at, p.source_recovery_required,
    event_presence.present is true,
    capture_end.sequence is not null,
    coalesce(capture_end.status = 'interrupted', false),
    case when receipt.value->'version' = '1'::jsonb
      and (receipt.value->>'category', receipt.value->>'code') in (
        ('configuration', 'credentials'), ('configuration', 'sandbox_configuration'),
        ('configuration', 'repository_configuration'), ('configuration', 'agent_configuration'),
        ('agent_exit', 'agent_exit'), ('agent_exit', 'agent_incomplete'),
        ('timeout', 'timeout'), ('budget', 'budget'), ('publication', 'publication'), ('unknown', 'unknown'))
      then jsonb_build_object('version', 1, 'category', receipt.value->>'category',
        'code', receipt.value->>'code')::text
      else null end,
    p.input_tokens, p.output_tokens, p.total_cost_usd,
    p.token_provenance, p.cost_provenance, p.usage_finalized_at, expiry.expired_at,
    p.factory_id, stage_history.ordinal, newer.id
  from page p
  cross join lateral (
    select count(*)::integer as ordinal
    from public.agent_runs prior
    where prior.workspace_id = p_workspace_id and prior.session_id = p.session_id
      and prior.stage_id is not distinct from p.stage_id
      and (prior.created_at, prior.id) <= (p.created_at, p.id)
  ) stage_history
  left join lateral (
    select later.id
    from public.agent_runs later
    where p.status in ('error', 'canceled') and later.workspace_id = p_workspace_id
      and later.session_id = p.session_id and later.stage_id is not distinct from p.stage_id
      and (later.created_at, later.id) > (p.created_at, p.id)
    order by later.created_at, later.id
    limit 1
  ) newer on true
  left join public.agent_run_transcript_expirations expiry
    on expiry.run_id = p.id and expiry.workspace_id = p_workspace_id
  left join lateral (
    select true as present from public.agent_run_events e
    where e.agent_run_id = p.id and e.workspace_id = p_workspace_id
      and e.attempt_count = p.attempt_count
    limit 1
  ) event_presence on true
  left join lateral (
    select e.sequence, e.payload->>'status' as status
    from public.agent_run_events e
    where e.agent_run_id = p.id and e.workspace_id = p_workspace_id
      and e.attempt_count = p.attempt_count and e.kind = 'capture_end'
    order by e.sequence desc limit 1
  ) capture_end on true
  left join lateral (
    select case when octet_length(m.message_md) <= 512 then
      case when m.message_md is json object then m.message_md::jsonb else null end
      else null end as value
    from public.agent_run_messages m
    where m.agent_run_id = p.id and m.workspace_id = p_workspace_id and m.kind = 'run_failure'
    limit 1
  ) receipt on true
  order by p.created_at desc, p.id desc;
end;
$$;

-- public.get_session_list_page from migration 20261215000000_align_retrying_session_browse_status.
create function pg_temp.previous_get_session_list_page(
  target_workspace_slug text,
  session_scope text default 'all',
  stage_filter_slug text default null,
  search_query text default null,
  page_limit integer default 50,
  cursor_updated_at timestamptz default null,
  cursor_id uuid default null,
  sort_key text default 'updated',
  cursor_number integer default null,
  target_factory_id uuid default null,
  status_filter text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_workspace_id uuid;
  v_factory_ids uuid[];
  v_limit integer := least(greatest(coalesce(page_limit, 50), 1), 100);
  v_scope text := case
    when session_scope in ('all', 'active', 'archived') then session_scope
    else 'all'
  end;
  v_sort text := case
    when sort_key in ('updated', 'oldest', 'number') then sort_key
    else 'updated'
  end;
  v_stage_slug text := nullif(stage_filter_slug, '');
  v_status text := case
    when status_filter in ('awaiting_review', 'in_progress', 'approved', 'rejected', 'failed')
      then status_filter
    else null
  end;
  v_search_raw text := nullif(
    regexp_replace(coalesce(search_query, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'),
    ''
  );
  v_search_digits text := null;
  v_search_number integer := null;
  v_search_query tsquery := null;
  v_search_like_pattern text := null;
  v_rows jsonb := '[]'::jsonb;
  v_stage_facets jsonb := '[]'::jsonb;
  v_scope_facets jsonb := jsonb_build_object('active', 0, 'archived', 0, 'all', 0);
  v_has_any_session boolean := false;
  v_has_more boolean := false;
begin
  if v_search_raw ~ '^#?[0-9]+$' then
    v_search_digits := ltrim(ltrim(v_search_raw, '#'), '0');
    -- Bound the cast first: malformed and arbitrarily large input stays text search.
    if length(v_search_digits) between 1 and 10 then
      if v_search_digits::bigint <= 2147483647 then
        v_search_number := v_search_digits::integer;
        v_search_raw := v_search_digits;
      end if;
    end if;
  end if;

  if v_search_raw is not null then
    v_search_query := websearch_to_tsquery('simple', v_search_raw);
    v_search_like_pattern := '%' ||
      replace(
        replace(
          replace(lower(v_search_raw), '\', '\\'),
          '%',
          '\%'
        ),
        '_',
        '\_'
      ) ||
      '%';
  end if;

  select w.id
  into v_workspace_id
  from public.workspaces w
  join public.workspace_members wm
    on wm.workspace_id = w.id
  where w.slug = target_workspace_slug
    and wm.user_id = auth.uid()
    and wm.is_active
    and wm.kind = 'human'
  limit 1;

  if v_workspace_id is null then
    return null;
  end if;

  select coalesce(array_agg(factory.id), '{}'::uuid[])
  into v_factory_ids
  from public.factories factory
  where factory.workspace_id = v_workspace_id
    and (target_factory_id is null or factory.id = target_factory_id)
    and internal.can_access_factory(factory.workspace_id, factory.id);

  select exists (
    select 1
    from public.sessions s
    where s.workspace_id = v_workspace_id
      and s.factory_id = any(v_factory_ids)
  )
  into v_has_any_session;

  with matching as materialized (
    select
      s.id,
      s.archived_at,
      ps.id as stage_id,
      ps.created_at as stage_created_at,
      ps.updated_at as stage_updated_at,
      ps.name as stage_name,
      ps.position as stage_position,
      ps.slug as stage_slug,
      lr.latest_run_status
    from public.sessions s
    join public.pipeline_stages ps on ps.id = s.current_stage_id
    left join lateral (
      select ar.status as latest_run_status
      from public.agent_runs ar
      where v_status is not null
        and ar.workspace_id = v_workspace_id
        and ar.session_id = s.id
      order by ar.created_at desc, ar.id desc
      limit 1
    ) lr on true
    where s.workspace_id = v_workspace_id
      and s.factory_id = any(v_factory_ids)
      and (
        v_status is null
        or v_status = 'failed'
        or s.phase_status::text = v_status
        or (v_status = 'in_progress' and s.phase_status = 'rejected')
      )
      and (
        v_search_raw is null
        or s.number = v_search_number
        or s.search_document @@ v_search_query
        or s.search_text like v_search_like_pattern escape '\'
      )
      and (
        v_status is null
        or v_status = case
          when lr.latest_run_status = 'error' then 'failed'
          when s.phase_status = 'rejected'
            and lr.latest_run_status in ('queued', 'started', 'running')
            then 'in_progress'
          else s.phase_status::text
        end
      )
  ), stage_groups as (
    select
      (array_agg(stage_name order by stage_updated_at desc, stage_created_at desc, stage_id desc))[1] as name,
      (array_agg(stage_position order by stage_updated_at desc, stage_created_at desc, stage_id desc))[1] as position,
      stage_slug as slug,
      count(*)::integer as session_count
    from matching
    where (v_scope <> 'active' or archived_at is null)
      and (v_scope <> 'archived' or archived_at is not null)
    group by stage_slug
  ), filtered as (
    select
      s.id,
      s.archived_at,
      s.created_at,
      s.current_artifact_version,
      s.current_stage_id,
      s.linear_issue_id,
      s.linear_issue_url,
      s.number,
      s.phase_status,
      s.pipeline_id,
      s.rejection_count,
      s.title,
      s.updated_at,
      s.workspace_id,
      match.stage_name as current_stage_name,
      match.stage_position as current_stage_position,
      match.stage_slug as current_stage_slug,
      match.latest_run_status as matched_run_status,
      gr.full_name as repository_full_name,
      coalesce(prs.pull_request_count, 0)::integer as pull_request_count,
      coalesce(prs.pull_requests, '[]'::jsonb) as pull_requests
    from matching match
    join public.sessions s on s.id = match.id and s.workspace_id = v_workspace_id
    left join public.github_repositories gr
      on gr.id = s.github_repository_id
     and gr.workspace_id = v_workspace_id
     and gr.factory_id = s.factory_id
    left join lateral (
      select
        count(*)::integer as pull_request_count,
        jsonb_agg(
          jsonb_build_object(
            'branchName', spr.branch_name,
            'id', spr.id,
            'isDraft', spr.is_draft,
            'pullRequestNumber', spr.pull_request_number,
            'pullRequestState', spr.pull_request_state,
            'pullRequestUrl', spr.pull_request_url,
            'repositoryFullName', repo.full_name,
            'repositoryHtmlUrl', repo.html_url,
            'updatedAt', spr.updated_at
          )
          order by spr.created_at desc
        ) as pull_requests
      from public.session_pull_requests spr
      left join public.github_repositories repo
        on repo.id = spr.github_repository_id
       and repo.workspace_id = v_workspace_id
       and repo.factory_id = s.factory_id
      where spr.workspace_id = v_workspace_id
        and spr.session_id = s.id
        and (spr.github_repository_id is null or repo.id is not null)
    ) prs on true
    where (v_scope <> 'active' or match.archived_at is null)
      and (v_scope <> 'archived' or match.archived_at is not null)
      and (v_stage_slug is null or match.stage_slug = v_stage_slug)
      and (
        cursor_id is null
        or (
          v_search_number is not null
          and cursor_number = v_search_number
          and s.number <> v_search_number
        )
        or (
          coalesce(s.number = v_search_number, false)
            = coalesce(cursor_number = v_search_number, false)
          and (
            (
              v_sort = 'updated'
              and cursor_updated_at is not null
              and (
                s.updated_at < cursor_updated_at
                or (s.updated_at = cursor_updated_at and s.id < cursor_id)
              )
            )
            or (
              v_sort = 'oldest'
              and cursor_updated_at is not null
              and (
                s.updated_at > cursor_updated_at
                or (s.updated_at = cursor_updated_at and s.id > cursor_id)
              )
            )
            or (
              v_sort = 'number'
              and cursor_number is not null
              and (
                s.number < cursor_number
                or (s.number = cursor_number and s.id < cursor_id)
              )
            )
          )
        )
      )
    order by
      coalesce(s.number = v_search_number, false) desc,
      case when v_sort = 'updated' then s.updated_at end desc nulls last,
      case when v_sort = 'updated' then s.id::text end desc nulls last,
      case when v_sort = 'oldest' then s.updated_at end asc nulls last,
      case when v_sort = 'oldest' then s.id::text end asc nulls last,
      case when v_sort = 'number' then s.number end desc nulls last,
      case when v_sort = 'number' then s.id::text end desc nulls last
    limit v_limit + 1
  ),
  numbered as (
    select filtered.*, row_number() over () as rn
    from filtered
  ),
  with_latest_run as (
    select numbered.*, coalesce(numbered.matched_run_status, lr.latest_run_status) as latest_run_status
    from numbered
    left join lateral (
      select ar.status as latest_run_status
      from public.agent_runs ar
      where v_status is null
        and ar.workspace_id = v_workspace_id
        and ar.session_id = numbered.id
      order by ar.created_at desc, ar.id desc
      limit 1
    ) lr on true
  )
  select
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'archivedAt', archived_at,
          'createdAt', created_at,
          'currentArtifactVersion', current_artifact_version,
          'currentStageId', current_stage_id,
          'currentStageName', current_stage_name,
          'currentStagePosition', current_stage_position,
          'currentStageSlug', current_stage_slug,
          'id', id,
          'linearIssueId', linear_issue_id,
          'linearIssueUrl', linear_issue_url,
          'number', number,
          'phaseStatus', phase_status,
          'latestRunStatus', latest_run_status,
          'pipelineId', pipeline_id,
          'pullRequestCount', pull_request_count,
          'pullRequests', pull_requests,
          'rejectionCount', rejection_count,
          'repositoryFullName', repository_full_name,
          'title', title,
          'updatedAt', updated_at,
          'workspaceId', workspace_id
        )
        order by rn
      ) filter (where rn <= v_limit),
      '[]'::jsonb
    ),
    count(*) > v_limit,
    (
      select coalesce(
        jsonb_agg(
          jsonb_build_object('count', session_count, 'name', name, 'position', position, 'slug', slug)
          order by position, name
        ),
        '[]'::jsonb
      )
      from stage_groups
    ),
    (
      select jsonb_build_object(
        'active', count(*) filter (where archived_at is null)::integer,
        'archived', count(*) filter (where archived_at is not null)::integer,
        'all', count(*)::integer
      )
      from matching
      where v_stage_slug is null or stage_slug = v_stage_slug
    )
  into v_rows, v_has_more, v_stage_facets, v_scope_facets
  from with_latest_run;

  if v_stage_slug is not null and not (v_stage_facets @> jsonb_build_array(jsonb_build_object('slug', v_stage_slug))) then
    select v_stage_facets || coalesce((
      select jsonb_build_array(
        jsonb_build_object('count', 0, 'name', ps.name, 'position', ps.position, 'slug', ps.slug)
      )
      from public.pipeline_stages ps
      join public.pipelines pipeline
        on pipeline.id = ps.pipeline_id
       and pipeline.workspace_id = ps.workspace_id
      where pipeline.workspace_id = v_workspace_id
        and pipeline.factory_id = any(v_factory_ids)
        and ps.slug = v_stage_slug
      order by ps.updated_at desc, ps.created_at desc, ps.id desc
      limit 1
    ), '[]'::jsonb)
    into v_stage_facets;
  end if;

  return jsonb_build_object(
    'hasAnySession', v_has_any_session,
    'hasMore', v_has_more,
    'scopeFacets', v_scope_facets,
    'sessions', v_rows,
    'stageFacets', v_stage_facets,
    'workspaceId', v_workspace_id
  );
end;
$$;

-- Read helpers -------------------------------------------------------------------------
create temp table fixture_probe_sessions as
select 's' || slot as label, pg_temp.tid(6, slot) as id from fixture_sessions
union all select 'null', null::uuid
union all select 'unknown', 'ffffffff-ffff-4fff-8fff-ffffffffffff'::uuid;
grant select on fixture_probe_sessions to authenticated;

-- The helper's answer for every fixture session, a null and an unknown id.
create function pg_temp.session_access(previous boolean) returns text language sql stable as $$
  select string_agg(probe.label || '=' || (case when previous then pg_temp.previous_can_access_session(probe.id)
      else internal.can_access_session(probe.id) end)::text, ' ' order by probe.label)
  from fixture_probe_sessions probe;
$$;

-- Rows the caller sees through policies that call internal.can_access_session.
create function pg_temp.visible_rows() returns text language sql stable as $$
  select 'runs:' || coalesce((select string_agg(run.slot::text, ',' order by run.slot) from fixture_runs run
      where exists (select 1 from public.agent_runs visible where visible.id = pg_temp.tid(7, run.slot))), '')
    || ' prs:' || coalesce((select string_agg(pr.slot::text, ',' order by pr.slot) from generate_series(1, 4) pr(slot)
      where exists (select 1 from public.session_pull_requests visible where visible.id = pg_temp.tid(10, pr.slot))), '')
    || ' expiries:' || (select count(*) from public.agent_run_transcript_expirations expiry
      where expiry.run_id = pg_temp.tid(7, 5));
$$;

create function pg_temp.run_slot(run uuid) returns integer language sql immutable as $$
  select nullif(regexp_replace(run::text, '^.*-', ''), '')::bigint::integer;
$$;

-- Catalog cases: workspace, cursor run, session, status, provider, stage, run, limit, factory.
create temp table catalog_cases(label text primary key, workspace_slot integer, cursor_run integer,
  session_slot integer, status public.agent_run_status, provider text, stage_slot integer, run_slot integer,
  page_limit integer, factory_slot integer);
insert into catalog_cases values
  ('default', 1, null, null, null, null, null, null, 20, null),
  ('limit-null', 1, null, null, null, null, null, null, null, null),
  ('limit-3', 1, null, null, null, null, null, null, 3, null),
  ('cursor-run-6', 1, 6, null, null, null, null, null, 4, null),
  ('cursor-run-13', 1, 13, null, null, null, null, null, 4, null),
  ('cursor-run-10', 1, 10, null, null, null, null, null, 2, 1),
  ('factory-1', 1, null, null, null, null, null, null, 20, 1),
  ('factory-2', 1, null, null, null, null, null, null, 20, 2),
  ('factory-foreign', 1, null, null, null, null, null, null, 20, 3),
  ('session-1', 1, null, 1, null, null, null, null, 20, null),
  ('session-6', 1, null, 6, null, null, null, null, 20, null),
  ('session-benchmark', 1, null, 5, null, null, null, null, 20, null),
  ('session-foreign', 1, null, 7, null, null, null, null, 20, null),
  ('status-error', 1, null, null, 'error', null, null, null, 20, null),
  ('status-canceled', 1, null, null, 'canceled', null, null, null, 20, null),
  ('provider-codex', 1, null, null, null, 'codex', null, null, 20, null),
  ('stage-build', 1, null, null, null, null, 12, null, 20, null),
  ('run-11', 1, null, null, null, null, null, 11, 1, null),
  ('run-benchmark', 1, null, null, null, null, null, 9, 1, null),
  ('run-foreign', 1, null, null, null, null, null, 12, 1, null),
  ('other-workspace', 2, null, null, null, null, null, null, 20, null);
grant select on catalog_cases to authenticated;

create function pg_temp.catalog_rows(c catalog_cases, previous boolean) returns text[] language plpgsql as $$
declare
  result text[];
  cursor_created_at timestamptz := '2026-06-03T00:00:00Z'::timestamptz
    + make_interval(mins => (select run.minute from fixture_runs run where run.slot = c.cursor_run));
begin
  if previous then
    select array_agg(page::text order by page.ordinality) into result
    from pg_temp.previous_list_workspace_run_catalog(pg_temp.tid(1, c.workspace_slot), cursor_created_at,
      pg_temp.tid(7, c.cursor_run), pg_temp.tid(6, c.session_slot), c.status, c.provider, pg_temp.tid(5, c.stage_slot),
      pg_temp.tid(7, c.run_slot), c.page_limit,
      (select factory.id from fixture_factories factory where factory.slot = c.factory_slot)) with ordinality page;
  else
    select array_agg(page::text order by page.ordinality) into result
    from public.list_workspace_run_catalog(pg_temp.tid(1, c.workspace_slot), cursor_created_at,
      pg_temp.tid(7, c.cursor_run), pg_temp.tid(6, c.session_slot), c.status, c.provider, pg_temp.tid(5, c.stage_slot),
      pg_temp.tid(7, c.run_slot), c.page_limit,
      (select factory.id from fixture_factories factory where factory.slot = c.factory_slot)) with ordinality page;
  end if;
  return coalesce(result, '{}');
exception when sqlstate 'P0002' then
  return array['unavailable: ' || sqlerrm];
end;
$$;

-- Labels of catalog cases whose rows differ from the previous definition, and the row
-- count of every case (so a matrix of empty pages cannot pass unnoticed).
create function pg_temp.catalog_mismatches() returns text language sql as $$
  select coalesce(string_agg(c.label, ' ' order by c.label), '') from catalog_cases c
  where pg_temp.catalog_rows(c, false) is distinct from pg_temp.catalog_rows(c, true);
$$;
create function pg_temp.catalog_counts() returns text language sql as $$
  select string_agg(c.label || '=' || cardinality(pg_temp.catalog_rows(c, false)), ' ' order by c.label)
  from catalog_cases c where cardinality(pg_temp.catalog_rows(c, false)) > 0;
$$;

-- The default page as "run:events/capture end/interrupted/expired/stage ordinal/newer run".
create function pg_temp.catalog_page(workspace_slot integer default 1) returns text language plpgsql as $$
begin
  return (select coalesce(string_agg(pg_temp.run_slot(page.run_id) || ':' ||
      case when page.has_events then 'h' else '-' end || case when page.capture_ended then 'e' else '-' end ||
      case when page.capture_interrupted then 'i' else '-' end ||
      case when page.transcript_expired_at is not null then 'x' else '-' end || '/' ||
      page.stage_ordinal || '/' || coalesce(pg_temp.run_slot(page.newer_run_id)::text, '-'),
    ' ' order by page.ordinality), '')
  from public.list_workspace_run_catalog(pg_temp.tid(1, workspace_slot)) with ordinality page);
exception when sqlstate 'P0002' then
  return 'unavailable';
end;
$$;

-- Session list cases. Each case is read twice: the first page and, when it has more, the
-- page after its last row.
create temp table list_cases(label text primary key, workspace_slug text, scope text, stage text, search text,
  page_limit integer, sort text, factory_slot integer, status text);
insert into list_cases values
  ('all-updated', 'member-read-latency', 'all', null, null, 50, 'updated', null, null),
  ('all-oldest', 'member-read-latency', 'all', null, null, 50, 'oldest', null, null),
  ('all-number', 'member-read-latency', 'all', null, null, 50, 'number', null, null),
  ('active', 'member-read-latency', 'active', null, null, 50, 'updated', null, null),
  ('archived', 'member-read-latency', 'archived', null, null, 50, 'updated', null, null),
  ('bad-scope-and-sort', 'member-read-latency', 'bogus', null, null, null, 'bogus', null, null),
  ('stage-plan', 'member-read-latency', 'all', 'plan', null, 50, 'updated', null, null),
  ('stage-build-active', 'member-read-latency', 'active', 'build', null, 50, 'updated', null, null),
  ('stage-absent', 'member-read-latency', 'all', 'review', null, 50, 'updated', null, null),
  ('search-text', 'member-read-latency', 'all', null, 'alpha', 50, 'updated', null, null),
  ('search-number', 'member-read-latency', 'all', null, '#2', 50, 'updated', null, null),
  ('search-number-paged', 'member-read-latency', 'all', null, '3', 1, 'updated', null, null),
  ('search-prefix', 'member-read-latency', 'all', null, 'LAT', 50, 'number', null, null),
  ('status-awaiting', 'member-read-latency', 'all', null, null, 50, 'updated', null, 'awaiting_review'),
  ('status-in-progress', 'member-read-latency', 'all', null, null, 50, 'updated', null, 'in_progress'),
  ('status-approved', 'member-read-latency', 'all', null, null, 50, 'updated', null, 'approved'),
  ('status-rejected', 'member-read-latency', 'all', null, null, 50, 'updated', null, 'rejected'),
  ('status-failed', 'member-read-latency', 'all', null, null, 50, 'updated', null, 'failed'),
  ('page-2-updated', 'member-read-latency', 'all', null, null, 2, 'updated', null, null),
  ('page-2-oldest', 'member-read-latency', 'all', null, null, 2, 'oldest', null, null),
  ('page-2-number', 'member-read-latency', 'all', null, null, 2, 'number', null, null),
  ('page-1-status', 'member-read-latency', 'all', null, null, 1, 'updated', null, 'in_progress'),
  ('factory-1', 'member-read-latency', 'all', null, null, 50, 'updated', 1, null),
  ('factory-2', 'member-read-latency', 'all', null, null, 50, 'updated', 2, null),
  ('factory-foreign', 'member-read-latency', 'all', null, null, 50, 'updated', 3, null),
  ('other-workspace', 'member-read-latency-other', 'all', null, null, 50, 'updated', null, null),
  ('unknown-workspace', 'member-read-latency-missing', 'all', null, null, 50, 'updated', null, null);
grant select on list_cases to authenticated;

create function pg_temp.list_page(c list_cases, previous boolean, cursor_row jsonb default null) returns jsonb
language plpgsql as $$
declare
  factory uuid := (select factory.id from fixture_factories factory where factory.slot = c.factory_slot);
  cursor_updated timestamptz := (cursor_row->>'updatedAt')::timestamptz;
  cursor_session uuid := (cursor_row->>'id')::uuid;
  cursor_session_number integer := (cursor_row->>'number')::integer;
begin
  if previous then
    return pg_temp.previous_get_session_list_page(c.workspace_slug, c.scope, c.stage, c.search, c.page_limit,
      cursor_updated, cursor_session, c.sort, cursor_session_number, factory, c.status);
  end if;
  return public.get_session_list_page(c.workspace_slug, c.scope, c.stage, c.search, c.page_limit,
    cursor_updated, cursor_session, c.sort, cursor_session_number, factory, c.status);
end;
$$;

-- Labels of list cases whose first or second page differs from the previous definition.
create function pg_temp.list_mismatches() returns text language plpgsql as $$
declare
  c list_cases;
  first_page jsonb;
  mismatches text[] := '{}';
begin
  for c in select * from list_cases order by label loop
    first_page := pg_temp.list_page(c, false);
    if first_page is distinct from pg_temp.list_page(c, true) then
      mismatches := mismatches || c.label;
    elsif coalesce((first_page->>'hasMore')::boolean, false) then
      if pg_temp.list_page(c, false, first_page->'sessions'->-1)
          is distinct from pg_temp.list_page(c, true, first_page->'sessions'->-1) then
        mismatches := mismatches || (c.label || ':page-2');
      end if;
    end if;
  end loop;
  return array_to_string(mismatches, ' ');
end;
$$;

-- Session numbers on the first page of every non-empty case, and how many cases page.
create function pg_temp.list_numbers() returns text language sql as $$
  select string_agg(c.label || '=' || (
      select string_agg(session->>'number', ',' order by ordinality)
      from jsonb_array_elements(pg_temp.list_page(c, false)->'sessions') with ordinality item(session, ordinality)),
    ' ' order by c.label)
  from list_cases c where jsonb_array_length(coalesce(pg_temp.list_page(c, false)->'sessions', '[]')) > 0;
$$;
create function pg_temp.list_paged_cases() returns integer language sql as $$
  select count(*)::integer from list_cases c where (pg_temp.list_page(c, false)->>'hasMore')::boolean;
$$;

-- One page row as "number:latest run status:pull request numbers:repository".
create function pg_temp.list_cards(slug text default 'member-read-latency') returns text language sql as $$
  select coalesce(string_agg((session->>'number') || ':' || coalesce(session->>'latestRunStatus', '-') || ':' ||
      coalesce((select string_agg(pr->>'pullRequestNumber' || coalesce('@' || (pr->>'repositoryFullName'), ''), ',' order by ordinality)
        from jsonb_array_elements(session->'pullRequests') with ordinality pull(pr, ordinality)), '-') || ':' ||
      coalesce(session->>'repositoryFullName', '-'),
    ' ' order by ordinality), '')
  from jsonb_array_elements(public.get_session_list_page(slug, sort_key => 'number')->'sessions')
    with ordinality item(session, ordinality);
$$;

-- Helper hardening ---------------------------------------------------------------------
select ok(prosecdef and provolatile = 's' and proconfig = array['search_path=""']
    and prolang = (select oid from pg_language where lanname = 'plpgsql')
    and prorettype = 'boolean'::regtype and pg_get_userbyid(proowner) = 'postgres',
  'internal.can_access_session is a stable PL/pgSQL definer owned by postgres with an empty search path')
from pg_proc where oid = 'internal.can_access_session(uuid)'::regprocedure;
select is((select pg_get_function_arguments('internal.can_access_session(uuid)'::regprocedure)),
  'target_session_id uuid', 'internal.can_access_session keeps its argument');
select ok(has_function_privilege(role_name, 'internal.can_access_session(uuid)', 'EXECUTE'),
  role_name || ' can evaluate internal.can_access_session')
from (values ('authenticated'), ('service_role')) roles(role_name);
select ok(not has_function_privilege(role_name, 'internal.can_access_session(uuid)', 'EXECUTE'),
  role_name || ' cannot execute internal.can_access_session')
from (values ('anon'), ('public')) roles(role_name);
select is((select array_agg(acl.grantee::regrole::text order by acl.grantee::regrole::text)
    from pg_proc, aclexplode(proacl) acl where oid = 'internal.can_access_session(uuid)'::regprocedure),
  array['authenticated', 'postgres', 'service_role'], 'internal.can_access_session keeps its grants');
select ok(not prosecdef and proconfig @> array['search_path=""', 'plan_cache_mode=force_custom_plan'],
  'the run catalog stays invoker with its configuration')
from pg_proc where oid = 'public.list_workspace_run_catalog(uuid,timestamptz,uuid,uuid,public.agent_run_status,text,uuid,uuid,integer,uuid,uuid,uuid)'::regprocedure;
select ok(not prosecdef and proconfig = array['search_path=public, pg_temp'],
  'the session list stays invoker with its search path')
from pg_proc where oid = 'public.get_session_list_page(text,text,text,text,integer,timestamptz,uuid,text,integer,uuid,text)'::regprocedure;
select is((select array_agg(acl.grantee::regrole::text order by acl.grantee::regrole::text)
    from pg_proc, aclexplode(proacl) acl where oid = signature::regprocedure),
  array['authenticated', 'postgres'], signature || ' keeps its grants')
from (values ('public.list_workspace_run_catalog(uuid,timestamptz,uuid,uuid,public.agent_run_status,text,uuid,uuid,integer,uuid,uuid,uuid)'),
  ('public.get_session_list_page(text,text,text,text,integer,timestamptz,uuid,text,integer,uuid,text)')) rpc(signature);
select is((select indexdef from pg_indexes where schemaname = 'public'
    and indexname = 'agent_runs_workspace_session_created_id_idx'),
  'CREATE INDEX agent_runs_workspace_session_created_id_idx ON public.agent_runs USING btree (workspace_id, session_id, created_at DESC, id DESC)',
  'latest-run lookups have a workspace and session ordered index');
-- Session-only run reads (timeline, run pages, active run) need an index led
-- by session_id; the workspace-led one cannot serve them.
select is((select indexdef from pg_indexes where schemaname = 'public'
    and indexname = 'agent_runs_session_created_id_idx'),
  'CREATE INDEX agent_runs_session_created_id_idx ON public.agent_runs USING btree (session_id, created_at DESC, id DESC)',
  'session-scoped run lookups keep their session ordered index');

-- Dashboard cards as "number:latest run:status", lane by lane.
create function pg_temp.dashboard_cards(factory_slot integer, workspace_slot integer default 1) returns text
language sql as $$
  select coalesce(string_agg((card->>'number') || ':' || coalesce(pg_temp.run_slot((card->>'latestRunId')::uuid)::text, '-')
      || ':' || coalesce(card->>'latestRunStatus', '-'), ' ' order by lane_ordinality, card_ordinality), '')
  from jsonb_array_elements(public.get_filtered_pipeline_dashboard_page(pg_temp.tid(1, workspace_slot),
      target_factory_id => (select factory.id from fixture_factories factory where factory.slot = factory_slot))->'lanes')
    with ordinality lane(lane, lane_ordinality)
  cross join lateral jsonb_array_elements(lane->'cards') with ordinality card(card, card_ordinality);
$$;

-- Identity matrix ------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
-- Every read as one caller: the new helper answers like the previous definition, the
-- policies built on it expose the expected rows, and the catalog and the session list
-- return exactly what their previous definitions return for every case.
create function pg_temp.check_identity(who text, expected_access text, expected_rows text,
  expected_catalog text, expected_cards text, expected_dashboard text)
returns setof text language plpgsql as $$
begin
  return next is(pg_temp.session_access(false), expected_access, who || ': internal.can_access_session answers');
  return next is(pg_temp.session_access(false), pg_temp.session_access(true),
    who || ': internal.can_access_session matches its previous definition');
  return next is(pg_temp.visible_rows(), expected_rows, who || ': runs, pull requests and expiries visible through policies');
  return next is(pg_temp.catalog_page(), expected_catalog, who || ': run catalog default page');
  return next is(pg_temp.catalog_mismatches(), '', who || ': run catalog matches its previous definition for every case');
  return next is(pg_temp.list_cards(), expected_cards, who || ': session list rows by number');
  return next is(pg_temp.list_mismatches(), '', who || ': session list matches its previous definition for every case and next page');
  return next is(pg_temp.dashboard_cards(1) || ' | ' || pg_temp.dashboard_cards(2), expected_dashboard,
    who || ': pipeline dashboard cards and latest runs');
end;
$$;

set local request.jwt.claim.sub = '1a7e0000-0000-4000-8000-000000000001';
select * from pg_temp.check_identity('owner',
  'null=false s1=true s2=true s3=true s4=true s5=false s6=true s7=false unknown=false',
  'runs:1,2,3,4,5,6,7,8,10,11,13,14 prs:1,2,3 expiries:1',
  '14:----/3/- 11:h---/2/- 10:----/1/11 8:----/2/- 7:----/1/8 13:----/2/- 6:----/1/- 5:---x/1/- 4:----/1/- 3:----/1/- 2:hei-/2/- 1:he--/1/-',
  '6:success:61@fixture/repo-2:fixture/repo-2 4:queued:-:- 3:canceled:-:- 2:running:-:- 1:error:12,11@fixture/repo-1:fixture/repo-1',
  '1:2:error 4:8:queued 2:4:running | 6:14:success');
select is(pg_temp.list_numbers(),
  'active=1,2,4,6 all-number=6,4,3,2,1 all-oldest=6,4,3,2,1 all-updated=1,2,3,4,6 archived=3 '
  'bad-scope-and-sort=1,2,3,4,6 factory-1=1,2,3,4 factory-2=6 page-1-status=2 page-2-number=6,4 page-2-oldest=6,4 '
  'page-2-updated=1,2 search-number=2 search-number-paged=3 search-prefix=6,4,3,2,1 search-text=1 stage-build-active=2 '
  'stage-plan=1,4,6 status-approved=3 status-awaiting=6 status-failed=1 status-in-progress=2,4',
  'owner: every session list case returns the expected sessions in order');
select is(pg_temp.list_paged_cases(), 4, 'owner: four session list cases continue on a second page');
select is(pg_temp.catalog_counts(),
  'cursor-run-10=2 cursor-run-13=4 cursor-run-6=4 default=12 factory-1=9 factory-2=3 limit-3=3 limit-null=12 '
  'other-workspace=1 provider-codex=8 run-11=1 session-1=2 session-6=3 stage-build=3 status-canceled=2 status-error=2',
  'owner: the catalog cases cover non-empty pages, cursors and every filter');
select is(pg_temp.catalog_rows(row('other-workspace', 2, null, null, null, null, null, null, 20, null)::catalog_cases, false),
  array['unavailable: Run catalog workspace is unavailable.'], 'owner: another workspace''s catalog fails closed');

set local request.jwt.claim.sub = '1a7e0000-0000-4000-8000-000000000002';
select * from pg_temp.check_identity('admin',
  'null=false s1=true s2=true s3=true s4=true s5=false s6=true s7=false unknown=false',
  'runs:1,2,3,4,5,6,7,8,10,11,13,14 prs:1,2,3 expiries:1',
  '14:----/3/- 11:h---/2/- 10:----/1/11 8:----/2/- 7:----/1/8 13:----/2/- 6:----/1/- 5:---x/1/- 4:----/1/- 3:----/1/- 2:hei-/2/- 1:he--/1/-',
  '6:success:61@fixture/repo-2:fixture/repo-2 4:queued:-:- 3:canceled:-:- 2:running:-:- 1:error:12,11@fixture/repo-1:fixture/repo-1',
  '1:2:error 4:8:queued 2:4:running | 6:14:success');

set local request.jwt.claim.sub = '1a7e0000-0000-4000-8000-000000000003';
select * from pg_temp.check_identity('default-factory member',
  'null=false s1=true s2=true s3=true s4=true s5=false s6=false s7=false unknown=false',
  'runs:1,2,3,4,5,6,7,8,13 prs:1,2 expiries:1',
  '8:----/2/- 7:----/1/8 13:----/2/- 6:----/1/- 5:---x/1/- 4:----/1/- 3:----/1/- 2:hei-/2/- 1:he--/1/-',
  '4:queued:-:- 3:canceled:-:- 2:running:-:- 1:error:12,11@fixture/repo-1:fixture/repo-1',
  '1:2:error 4:8:queued 2:4:running | ');
select is(pg_temp.list_numbers(),
  'active=1,2,4 all-number=4,3,2,1 all-oldest=4,3,2,1 all-updated=1,2,3,4 archived=3 bad-scope-and-sort=1,2,3,4 '
  'factory-1=1,2,3,4 page-1-status=2 page-2-number=4,3 page-2-oldest=4,3 page-2-updated=1,2 search-number=2 '
  'search-number-paged=3 search-prefix=4,3,2,1 search-text=1 stage-build-active=2 stage-plan=1,4 status-approved=3 '
  'status-failed=1 status-in-progress=2,4',
  'default-factory member: every session list case returns only their factory''s sessions in order');
select is(pg_temp.list_paged_cases(), 4, 'default-factory member: four session list cases continue on a second page');

set local request.jwt.claim.sub = '1a7e0000-0000-4000-8000-000000000008';
select * from pg_temp.check_identity('sibling-factory member',
  'null=false s1=false s2=false s3=false s4=false s5=false s6=true s7=false unknown=false',
  'runs:10,11,14 prs:3 expiries:0',
  '14:----/3/- 11:h---/2/- 10:----/1/11',
  '6:success:61@fixture/repo-2:fixture/repo-2',
  ' | 6:14:success');

set local request.jwt.claim.sub = '1a7e0000-0000-4000-8000-000000000004';
select * from pg_temp.check_identity('revoked factory member',
  'null=false s1=false s2=false s3=false s4=false s5=false s6=false s7=false unknown=false',
  'runs: prs: expiries:0', '', '', ' | ');

set local request.jwt.claim.sub = '1a7e0000-0000-4000-8000-000000000005';
select * from pg_temp.check_identity('inactive member',
  'null=false s1=false s2=false s3=false s4=false s5=false s6=false s7=false unknown=false',
  'runs: prs: expiries:0', 'unavailable', '', ' | ');

set local request.jwt.claim.sub = '1a7e0000-0000-4000-8000-000000000006';
select * from pg_temp.check_identity('non-member',
  'null=false s1=false s2=false s3=false s4=false s5=false s6=false s7=false unknown=false',
  'runs: prs: expiries:0', 'unavailable', '', ' | ');

set local request.jwt.claim.sub = '1a7e0000-0000-4000-8000-000000000007';
select * from pg_temp.check_identity('other workspace owner',
  'null=false s1=false s2=false s3=false s4=false s5=false s6=false s7=true unknown=false',
  'runs:12 prs:4 expiries:0', 'unavailable', '', ' | ');
select is(pg_temp.catalog_page(2), '12:----/1/-', 'other workspace owner: reads their own run catalog');
select is(pg_temp.list_cards('member-read-latency-other'), '1:success:71:-',
  'other workspace owner: reads their own session list');

-- A service-role claim sees every production session; benchmark trials stay hidden.
set local request.jwt.claim.sub = '';
set local request.jwt.claim.role = 'service_role';
select is(pg_temp.session_access(false), 'null=false s1=true s2=true s3=true s4=true s5=false s6=true s7=true unknown=false',
  'service-role claim: internal.can_access_session admits every production session');
select is(pg_temp.session_access(false), pg_temp.session_access(true),
  'service-role claim: internal.can_access_session matches its previous definition');
set local request.jwt.claim.role = 'authenticated';

-- Realtime evaluates policies with request.jwt.claims and a primary-key probe.
set local request.jwt.claims = '{"sub":"1a7e0000-0000-4000-8000-000000000003","role":"authenticated"}';
select ok(exists(select 1 from public.agent_runs where id = pg_temp.tid(7, 1)),
  'a realtime-style probe admits a factory member''s run');
select ok(not exists(select 1 from public.agent_runs where id = pg_temp.tid(7, 10)),
  'a realtime-style probe refuses another factory''s run');
select ok(not exists(select 1 from public.session_pull_requests where id = pg_temp.tid(10, 3)),
  'a realtime-style probe refuses another factory''s pull request');
select is(pg_temp.session_access(false), pg_temp.session_access(true),
  'realtime-style claims: internal.can_access_session matches its previous definition');
set local request.jwt.claims = '';
reset role;

-- Anonymous callers reach none of it.
set local role anon;
select throws_ok($$select * from public.list_workspace_run_catalog('1a7e0000-0001-4000-8000-000000000001')$$,
  '42501', 'permission denied for function list_workspace_run_catalog', 'anonymous callers cannot read the run catalog');
select throws_ok($$select public.get_session_list_page('member-read-latency')$$,
  '42501', 'permission denied for function get_session_list_page', 'anonymous callers cannot read the session list');
select throws_ok($$select internal.can_access_session('1a7e0000-0006-4000-8000-000000000001')$$,
  '42501', null, 'anonymous callers cannot evaluate the session helper');
select throws_ok($$select 1 from public.agent_runs$$, '42501', 'permission denied for table agent_runs',
  'anonymous callers cannot read runs');
reset role;

-- Deletion requested: the owner loses access, exactly as before.
update public.workspaces set deletion_requested_at = clock_timestamp() where id = pg_temp.tid(1, 1);
set local role authenticated;
set local request.jwt.claim.sub = '1a7e0000-0000-4000-8000-000000000001';
select * from pg_temp.check_identity('owner of a workspace with deletion requested',
  'null=false s1=false s2=false s3=false s4=false s5=false s6=false s7=false unknown=false',
  'runs: prs: expiries:0', 'unavailable', '', ' | ');
reset role;

select * from finish();
rollback;
