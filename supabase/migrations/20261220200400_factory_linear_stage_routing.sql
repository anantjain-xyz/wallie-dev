-- Migration: factory_linear_stage_routing
--
-- Linear stage routing becomes per factory. Until now the rework stage and the
-- stage for automated landing lived in the single per-workspace
-- `workspace_linear_routing` row and were validated against the default
-- factory's active revision, so a workspace with several factories had one
-- routing that only made sense for the default factory.
--
-- 1. `public.factory_linear_stage_routing` holds one row per factory: the
--    rework stage slug (default `build`), the optional landing stage slug
--    (null means manual merge) and, once a factory definition is published,
--    the stable stage IDs. Every factory gets a row: existing factories are
--    backfilled here and new factories are seeded by a trigger. Readers treat
--    a missing row as those defaults and never raise.
-- 2. Backfill copies each workspace's current targets to its default factory,
--    so the default factory routes exactly as before. Other factories start
--    from the defaults; before this change they read the workspace targets,
--    which were validated against (and, once published, recorded with stage
--    IDs from) the default factory only.
-- 3. The Linear API key and the status mappings stay workspace-level.
--    `workspace_linear_routing.updated_at` remains the single routing version
--    that `apply_linear_session_transition` compares and share-locks: it
--    advances whenever any factory's stage routing changes (a trigger on
--    update, and the save command on insert), so a reconciler snapshot taken
--    before a stage-routing edit is refused as stale, exactly like a mapping
--    edit. Every routing writer locks the workspace routing row before the
--    factory row. Seeding a new factory's default row does not advance it:
--    a missing row and a default row route identically.
-- 4. `save_factory_linear_stage_routing` validates targets against that
--    factory's active revision stages (or, with no published definition,
--    against the factory's baseline pipeline, which is the default pipeline
--    for the default factory) and is factory-manager gated.
--    `read_factory_linear_stage_routing` returns a factory's routing, its
--    stage options and the active revision ID for the settings UI.
--    `save_linear_status_mappings` saves the workspace mappings alone.
--    `save_linear_routing_config` keeps its signature for onboarding and for
--    clients during rollout: it saves the mappings and the default factory's
--    stage routing.
-- 5. Readers move to the factory row: final approval (manual-merge archive
--    rule), `apply_linear_session_transition` (rework/landing target) and the
--    default pipeline rewrite (moving targets off archived stages). Only the
--    lookup changes; transition semantics, locks and guards are unchanged.
--    The workspace row's two stage columns are no longer read; they stay in
--    place (forward-only, no destructive drop here).

set lock_timeout = '5s';

-- ------------------------------------------------------------------ table

create table public.factory_linear_stage_routing (
  workspace_id uuid not null,
  factory_id uuid not null,
  rework_stage_slug text not null default 'build',
  land_stage_slug text,
  rework_stage_id uuid,
  land_stage_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint factory_linear_stage_routing_pkey primary key (workspace_id, factory_id),
  constraint factory_linear_stage_routing_factory_fkey foreign key (workspace_id, factory_id)
    references public.factories (workspace_id, id) on delete cascade,
  constraint factory_linear_stage_routing_rework_slug_format
    check (rework_stage_slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  constraint factory_linear_stage_routing_land_slug_format
    check (land_stage_slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$')
);

comment on table public.factory_linear_stage_routing is
  'Per-factory Linear stage routing: the Rework target and the optional automated landing stage. A missing row means rework at build and manual merge.';

alter table public.factory_linear_stage_routing enable row level security;

revoke all on table public.factory_linear_stage_routing from public, anon, authenticated;
grant select on table public.factory_linear_stage_routing to authenticated;
grant all on table public.factory_linear_stage_routing to service_role;

create policy factory_linear_stage_routing_select on public.factory_linear_stage_routing
  for select to authenticated
  using (internal.can_access_factory(workspace_id, factory_id));

create trigger factory_linear_stage_routing_touch_updated_at
  before update on public.factory_linear_stage_routing
  for each row execute function internal.touch_updated_at();

-- --------------------------------------------------------------- backfill

-- The default factory keeps the workspace's current targets (and stable IDs);
-- every other factory starts from the defaults. Idempotent: factories that
-- already have a row keep it. Kept as a function so pgTAP can prove it.
create function internal.backfill_factory_linear_stage_routing() returns integer
  language plpgsql
  set search_path to ''
as $$
declare inserted integer;
begin
  insert into public.factory_linear_stage_routing (
    workspace_id, factory_id, rework_stage_slug, land_stage_slug, rework_stage_id, land_stage_id
  )
  select factory.workspace_id, factory.id,
    case when factory.is_default then coalesce(routing.rework_stage_slug, 'build') else 'build' end,
    case when factory.is_default then routing.land_stage_slug end,
    case when factory.is_default then routing.rework_stage_id end,
    case when factory.is_default then routing.land_stage_id end
  from public.factories factory
  left join public.workspace_linear_routing routing on routing.workspace_id = factory.workspace_id
  on conflict (workspace_id, factory_id) do nothing;
  get diagnostics inserted = row_count;
  return inserted;
end;
$$;

revoke all on function internal.backfill_factory_linear_stage_routing() from public;
grant all on function internal.backfill_factory_linear_stage_routing() to service_role;

select internal.backfill_factory_linear_stage_routing();

-- ------------------------------------------------------------- triggers

create function internal.seed_factory_linear_stage_routing() returns trigger
  language plpgsql
  set search_path to ''
as $$
begin
  insert into public.factory_linear_stage_routing (workspace_id, factory_id)
  values (new.workspace_id, new.id)
  on conflict (workspace_id, factory_id) do nothing;
  return new;
end;
$$;

revoke all on function internal.seed_factory_linear_stage_routing() from public;
grant all on function internal.seed_factory_linear_stage_routing() to service_role;

create trigger factories_seed_linear_stage_routing
  after insert on public.factories
  for each row execute function internal.seed_factory_linear_stage_routing();

-- The workspace routing row's updated_at is the snapshot version that Linear
-- transitions compare. Advance it whenever a factory's stage routing changes.
create function internal.advance_workspace_linear_routing_version() returns trigger
  language plpgsql
  set search_path to ''
as $$
begin
  update public.workspace_linear_routing routing
  set updated_at = now()
  where routing.workspace_id = new.workspace_id;
  return null;
end;
$$;

revoke all on function internal.advance_workspace_linear_routing_version() from public;
grant all on function internal.advance_workspace_linear_routing_version() to service_role;

create trigger factory_linear_stage_routing_advance_workspace_version
  after update on public.factory_linear_stage_routing
  for each row execute function internal.advance_workspace_linear_routing_version();

-- ---------------------------------------------------------- stage options

-- The stages a factory's Linear routing may target: the active revision's
-- stages when the factory has a published definition, otherwise the active
-- stages of its baseline pipeline (the workspace default pipeline for the
-- default factory, else the factory's oldest pipeline with active stages).
create function internal.factory_linear_stage_route_options(p_workspace_id uuid, p_factory_id uuid)
returns jsonb
  language plpgsql stable
  set search_path to ''
as $$
declare
  is_default_factory boolean;
  active_revision_id uuid;
  definition jsonb;
  baseline_pipeline_id uuid;
  stages jsonb;
begin
  select factory.is_default into is_default_factory from public.factories factory
  where (factory.workspace_id, factory.id) = (p_workspace_id, p_factory_id);
  if not found then
    raise exception 'Factory is unavailable.' using errcode = 'P0002';
  end if;

  select activation.revision_id, revision.definition_json::jsonb into active_revision_id, definition
  from public.factory_definition_activations activation
  join public.factory_definition_revisions revision
    on (revision.workspace_id, revision.factory_id, revision.id) =
      (activation.workspace_id, activation.factory_id, activation.revision_id)
  where (activation.workspace_id, activation.factory_id) = (p_workspace_id, p_factory_id)
  order by activation.activation_number desc limit 1;

  if active_revision_id is not null then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', stage->>'id', 'slug', stage->>'slug', 'name', coalesce(stage->>'name', stage->>'slug')
    ) order by ordinality), '[]'::jsonb) into stages
    from jsonb_array_elements(definition->'stages') with ordinality as stage_list(stage, ordinality);
  else
    select pipeline.id into baseline_pipeline_id from public.pipelines pipeline
    where (pipeline.workspace_id, pipeline.factory_id) = (p_workspace_id, p_factory_id)
      and case when is_default_factory then pipeline.is_default
        else exists (select 1 from public.pipeline_stages stage
          where stage.pipeline_id = pipeline.id and stage.archived_at is null) end
    order by pipeline.created_at, pipeline.id limit 1;
    select coalesce(jsonb_agg(jsonb_build_object('id', stage.id, 'slug', stage.slug, 'name', stage.name)
      order by stage.position), '[]'::jsonb) into stages
    from public.pipeline_stages stage
    where stage.pipeline_id = baseline_pipeline_id and stage.archived_at is null;
  end if;

  return jsonb_build_object('revisionId', active_revision_id, 'pipelineId', baseline_pipeline_id,
    'stages', stages);
end;
$$;

revoke all on function internal.factory_linear_stage_route_options(uuid, uuid) from public;
grant all on function internal.factory_linear_stage_route_options(uuid, uuid) to service_role;

-- --------------------------------------------------------------- commands

create function public.read_factory_linear_stage_routing(
  p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid
) returns jsonb
  language plpgsql security definer
  set search_path to ''
as $$
declare
  actor_member public.workspace_members%rowtype;
  can_manage boolean;
  routing public.factory_linear_stage_routing%rowtype;
  options jsonb;
begin
  select member.* into actor_member from public.workspace_members member
  join public.workspaces workspace on workspace.id = member.workspace_id
  where member.workspace_id = p_workspace_id and member.user_id = p_actor_user_id
    and member.kind = 'human' and member.is_active and workspace.deletion_requested_at is null;
  if not found then
    raise exception 'Active workspace member required.' using errcode = '42501';
  end if;
  can_manage := actor_member.role in ('owner', 'admin') or exists (
    select 1 from public.factory_members membership
    where (membership.workspace_id, membership.factory_id, membership.member_id) =
      (p_workspace_id, p_factory_id, actor_member.id)
      and membership.role = 'manager' and membership.revoked_at is null
  );
  if not can_manage and not exists (
    select 1 from public.factory_members membership
    where (membership.workspace_id, membership.factory_id, membership.member_id) =
      (p_workspace_id, p_factory_id, actor_member.id)
      and membership.revoked_at is null
  ) then
    raise exception 'Factory is unavailable.' using errcode = 'P0002';
  end if;

  options := internal.factory_linear_stage_route_options(p_workspace_id, p_factory_id);
  select * into routing from public.factory_linear_stage_routing stored
  where (stored.workspace_id, stored.factory_id) = (p_workspace_id, p_factory_id);
  if not found then
    routing.rework_stage_slug := 'build';
  end if;

  return jsonb_build_object(
    'canManage', can_manage,
    'revisionId', options->'revisionId',
    'stages', options->'stages',
    'routing', jsonb_build_object(
      'reworkStageSlug', routing.rework_stage_slug,
      'landStageSlug', routing.land_stage_slug,
      'reworkStageId', routing.rework_stage_id,
      'landStageId', routing.land_stage_id
    )
  );
end;
$$;

revoke all on function public.read_factory_linear_stage_routing(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.read_factory_linear_stage_routing(uuid, uuid, uuid) to service_role;

create function public.save_factory_linear_stage_routing(
  p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_rework_slug text,
  p_land_slug text default null, p_check_revision boolean default false,
  p_expected_revision_id uuid default null
) returns public.factory_linear_stage_routing
  language plpgsql security definer
  set search_path to ''
as $$
declare
  options jsonb;
  revision_id uuid;
  rework_id uuid;
  land_id uuid;
  result public.factory_linear_stage_routing;
begin
  perform internal.assert_workspace_accepts_work(p_workspace_id);
  perform internal.assert_factory_manager(p_workspace_id, p_factory_id, p_actor_user_id);
  perform internal.assert_factory_accepts_work(p_workspace_id, p_factory_id);

  options := internal.factory_linear_stage_route_options(p_workspace_id, p_factory_id);
  revision_id := (options->>'revisionId')::uuid;
  if p_check_revision and p_expected_revision_id is distinct from revision_id then
    raise exception 'The published pipeline changed. Reload the routing options before saving.' using errcode = 'PT409';
  end if;

  if revision_id is not null then
    select (stage->>'id')::uuid into rework_id from jsonb_array_elements(options->'stages') stage
      where stage->>'slug' = p_rework_slug;
    select (stage->>'id')::uuid into land_id from jsonb_array_elements(options->'stages') stage
      where stage->>'slug' = p_land_slug;
    if rework_id is null or (p_land_slug is not null and land_id is null) then
      raise exception 'Route targets must be part of the published pipeline.' using errcode = 'PT422';
    end if;
  else
    -- Serialize with a concurrent default pipeline rewrite of the same stages.
    perform 1 from public.pipelines pipeline
    where pipeline.id = (options->>'pipelineId')::uuid for share;
    if exists (
      select 1 from unnest(array[p_rework_slug, p_land_slug]) required(slug)
      where required.slug is not null and not exists (
        select 1 from public.pipeline_stages stage
        where stage.pipeline_id = (options->>'pipelineId')::uuid
          and stage.slug = required.slug and stage.archived_at is null
      )
    ) then
      raise exception 'Route targets must be active stages in the factory pipeline.' using errcode = 'PT422';
    end if;
  end if;

  -- Every routing writer locks the workspace routing row before a factory row.
  -- Advancing it here also covers the insert path, which the update trigger
  -- does not see.
  update public.workspace_linear_routing config set updated_at = now()
  where config.workspace_id = p_workspace_id;

  insert into public.factory_linear_stage_routing (
    workspace_id, factory_id, rework_stage_slug, land_stage_slug, rework_stage_id, land_stage_id
  ) values (p_workspace_id, p_factory_id, p_rework_slug, p_land_slug, rework_id, land_id)
  on conflict (workspace_id, factory_id) do update set
    rework_stage_slug = excluded.rework_stage_slug, land_stage_slug = excluded.land_stage_slug,
    rework_stage_id = excluded.rework_stage_id, land_stage_id = excluded.land_stage_id
  returning * into result;
  return result;
end;
$$;

revoke all on function public.save_factory_linear_stage_routing(uuid, uuid, uuid, text, text, boolean, uuid) from public, anon, authenticated;
grant execute on function public.save_factory_linear_stage_routing(uuid, uuid, uuid, text, text, boolean, uuid) to service_role;

create function public.save_linear_status_mappings(
  p_workspace_id uuid, p_actor_user_id uuid, p_status_mappings jsonb
) returns public.workspace_linear_routing
  language plpgsql security definer
  set search_path to ''
as $$
declare
  result public.workspace_linear_routing;
begin
  perform internal.assert_workspace_accepts_work(p_workspace_id);
  perform m.id from public.workspace_members m
  where m.workspace_id = p_workspace_id and m.user_id = p_actor_user_id
    and m.kind = 'human' and m.is_active and m.role in ('owner', 'admin') for share;
  if not found then
    raise exception 'Active workspace manager access is required.' using errcode = '42501';
  end if;

  insert into public.workspace_linear_routing (workspace_id, status_mappings)
  values (p_workspace_id, p_status_mappings)
  on conflict (workspace_id) do update set status_mappings = excluded.status_mappings
  returning * into result;
  return result;
end;
$$;

revoke all on function public.save_linear_status_mappings(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.save_linear_status_mappings(uuid, uuid, jsonb) to service_role;

-- Onboarding (and any client still on the combined contract during rollout)
-- saves the workspace mappings and the default factory's stage routing in one
-- transaction. The returned row's stage columns are no longer maintained.
create or replace function public.save_linear_routing_config(
  p_workspace_id uuid, p_actor_user_id uuid, p_rework_slug text, p_status_mappings jsonb,
  p_land_slug text default null, p_check_revision boolean default false,
  p_expected_revision_id uuid default null
) returns public.workspace_linear_routing
  language plpgsql security definer
  set search_path to ''
as $$
declare
  default_factory_id uuid;
  result public.workspace_linear_routing;
begin
  select factory.id into default_factory_id from public.factories factory
  where factory.workspace_id = p_workspace_id and factory.is_default;
  if not found then
    raise exception 'Factory is unavailable.' using errcode = 'P0002';
  end if;
  -- The factory save takes the factory lock before the workspace routing row,
  -- the order Linear transitions use, so it runs first.
  perform public.save_factory_linear_stage_routing(p_workspace_id, default_factory_id, p_actor_user_id,
    p_rework_slug, p_land_slug, p_check_revision, p_expected_revision_id);
  result := public.save_linear_status_mappings(p_workspace_id, p_actor_user_id, p_status_mappings);
  return result;
end;
$$;

-- ---------------------------------------------------------------- readers


CREATE OR REPLACE FUNCTION internal.approve_session_stage_before_execution_budget(target_session_id uuid, expected_workspace_id uuid, expected_stage_id uuid, expected_artifact_id uuid, expected_version integer, approver_member_id uuid, p_agent_model_provider text, p_agent_model_name text, p_run_type text DEFAULT 'project'::text, p_expected_review_revision bigint DEFAULT NULL::bigint) RETURNS TABLE(id uuid, pipeline_id uuid, current_stage_id uuid, current_stage_slug text, phase_status public.pipeline_phase_status, workspace_id uuid, linear_issue_url text, archived_at timestamp with time zone, current_artifact_version integer, rejection_count integer, job_id uuid, run_id uuid, job_created boolean)
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  reviewed_session public.sessions%rowtype;
  reviewed_stage public.pipeline_stages%rowtype;
  reviewer public.workspace_members%rowtype;
  next_stage public.pipeline_stages%rowtype;
  active_job public.agent_jobs%rowtype;
  published_run public.agent_runs%rowtype;
  queued_job_id uuid;
  queued_run_id uuid;
  queued_job_created boolean := false;
  approved_at_now timestamptz := now();
  reviewed_checkpoint uuid;
  agent jsonb;
begin
  -- This lock serializes review, publication, rejection, and canonical enqueue.
  -- NO KEY UPDATE also permits a legacy producer's session FK KEY SHARE lock.
  select s.* into reviewed_session from public.sessions s
  where s.id = target_session_id and s.workspace_id = expected_workspace_id
  for no key update;
  if not found or reviewed_session.archived_at is not null
     or reviewed_session.phase_status <> 'awaiting_review'
     or reviewed_session.current_stage_id is distinct from expected_stage_id
     or reviewed_session.current_artifact_version is distinct from expected_version then
    return;
  end if;

  if reviewed_session.current_artifact_id is null then
    raise exception 'Review artifact identity is unavailable. Run this stage again before reviewing.' using errcode = '55000';
  end if;
  if reviewed_session.current_artifact_id is distinct from expected_artifact_id then return; end if;

  select stage.* into reviewed_stage from internal.session_execution_stages(reviewed_session) stage
  where stage.id = expected_stage_id;
  if not found or not exists (
    select 1 from public.session_selected_stages selection
    where selection.session_id = reviewed_session.id
      and selection.workspace_id = reviewed_session.workspace_id
      and selection.stage_id = reviewed_stage.id
  ) then return; end if;
  -- Stage/version values can recur after an external reroute. The immutable
  -- artifact identity binds the decision to the markdown the reviewer saw.
  -- Slugs are editable labels; stored artifact slugs remain publication history.
  if not exists (
    select 1 from public.session_artifacts artifact
    where artifact.id = expected_artifact_id
      and artifact.session_id = reviewed_session.id
      and artifact.workspace_id = reviewed_session.workspace_id
      and artifact.stage_id = reviewed_stage.id
      and artifact.version = expected_version
  ) then return; end if;

  select member.* into reviewer from public.workspace_members member
  where member.id = approver_member_id and member.workspace_id = expected_workspace_id
    and member.is_active and member.kind = 'human';
  if not found then return; end if;
  if coalesce(reviewed_stage.anyone_can_approve, false) then
    null;
  elsif coalesce(array_length(reviewed_stage.approver_member_ids, 1), 0) > 0 then
    if not (reviewer.id = any(reviewed_stage.approver_member_ids)) then return; end if;
  elsif reviewer.role not in ('owner', 'admin') then
    return;
  end if;

  -- Every review writer takes the same session lock. Never obtain a fresh
  -- token here on behalf of a stale client; the caller must inspect the review.
  if p_expected_review_revision is null or p_expected_review_revision < 0
     or reviewed_session.artifact_review_revision is distinct from p_expected_review_revision then
    raise exception 'Review changed. Refresh the review before approving.' using errcode='PT412';
  end if;
  -- Include original requests carried across revisions, and legacy requests
  -- on earlier stages. Producing output never changes their human disposition.
  if exists (select 1 from public.artifact_review_threads thread
    where thread.session_id=reviewed_session.id and thread.workspace_id=expected_workspace_id
      and thread.kind='blocking' and thread.status='open') then
    raise exception 'Resolve or supersede open blocking requests before approving.' using errcode='PT409';
  end if;

  reviewed_checkpoint:=internal.assert_reviewed_git_checkpoint(reviewed_session.id,expected_workspace_id,expected_artifact_id);

  -- A publishing worker may still own the session's active queue key during
  -- PR delivery. Only its exact successful attempt is safe to complete here;
  -- queued/unpublished work is a competing intent, never silently canceled.
  select job.* into active_job from public.agent_jobs job
  where job.session_id = reviewed_session.id and job.workspace_id = expected_workspace_id
    and job.status in ('queued', 'started', 'running')
  for update;
  if found then
    select run.* into published_run from public.agent_runs run
    where run.agent_job_id = active_job.id
      and run.attempt_count = active_job.attempt_count
      and run.session_id = reviewed_session.id and run.workspace_id = expected_workspace_id
      and run.stage_id = reviewed_stage.id and run.status = 'success'
    for update;
    if not found or active_job.stage_id is distinct from reviewed_stage.id
       or not public.complete_session_job_attempt(active_job.id, active_job.attempt_count, published_run.id) then
      raise exception 'Session has active work that has not published the reviewed artifact.' using errcode = '55000';
    end if;
  end if;

  -- The session lock above also serializes this existence check with approval
  -- and Linear invalidation. Retain the first valid fact for the stable stage,
  -- including its original label, without discarding legacy decision history.
  insert into public.session_phase_completions (
    session_id, workspace_id, stage_id, stage_slug, completed_at, completed_by_member_id
  )
  select reviewed_session.id, expected_workspace_id, reviewed_stage.id, reviewed_stage.slug,
    approved_at_now, reviewer.id
  where not exists (
    select 1 from public.session_phase_completions completion
    where completion.session_id = reviewed_session.id and completion.stage_id = reviewed_stage.id
  );

  select stage.* into next_stage from internal.session_execution_stages(reviewed_session) stage
  join public.session_selected_stages selection
    on selection.stage_id = stage.id and selection.session_id = reviewed_session.id
      and selection.workspace_id = expected_workspace_id
  where stage.position > reviewed_stage.position
  order by stage.position asc limit 1;

  if next_stage.id is null then
    -- Final delivery approval validates the current artifact and, when the
    -- policy requires artifact approval for delivery, independently verified
    -- current PR readiness. The session lock above already serializes this
    -- gate with every refresh enqueue/finish and review writer, so a racing
    -- new head/base, policy or review revision cannot slip a stale Ready.
    perform internal.assert_delivery_readiness_gate(reviewed_session.id, expected_workspace_id);
    update public.sessions s set phase_status = 'approved',
      -- The session factory's Linear stage routing decides manual merge. A
      -- factory without a routing row has no landing stage (manual merge).
      archived_at = case when s.linear_issue_id is null or (
        select routing.land_stage_slug from public.factory_linear_stage_routing routing
        where (routing.workspace_id, routing.factory_id) = (expected_workspace_id, reviewed_session.factory_id)
      ) is not null then approved_at_now else s.archived_at end
    where s.id = reviewed_session.id;
  else
    update public.sessions s set current_stage_id = next_stage.id, current_artifact_id = null, phase_status = 'in_progress',
      current_artifact_version = coalesce((
        select max(artifact.version) from public.session_artifacts artifact
        where artifact.session_id = reviewed_session.id and artifact.stage_id = next_stage.id
      ), 0), rejection_count = 0
    where s.id = reviewed_session.id;

    if reviewed_session.execute_pinned_definition then
      agent := internal.factory_definition_stage_agent(
        internal.pinned_session_execution_definition(reviewed_session, next_stage.id), next_stage.id);
      p_agent_model_provider := agent->>'provider';
      p_agent_model_name := agent->>'model';
    end if;

    select queued.job_id, queued.run_id, queued.created
    into queued_job_id, queued_run_id, queued_job_created
    from public.enqueue_session_job_with_run(
      reviewed_session.id, expected_workspace_id, next_stage.id, reviewer.id, 'assignment',
      p_agent_model_provider, p_agent_model_name, p_run_type
    ) queued;
    if reviewed_checkpoint is not null then
      perform internal.prepare_session_job_git_input(queued_job_id,reviewed_checkpoint);
    end if;
    if queued_run_id is null then
      -- A concurrent legacy producer can win the queue-key INSERT without a
      -- run. The canonical helper holds its job lock; only queued work can be
      -- given a placeholder safely, before any worker claim/bootstrap.
      select job.* into active_job from public.agent_jobs job
      where job.id = queued_job_id and job.session_id = reviewed_session.id
        and job.workspace_id = expected_workspace_id for update;
      if not found or active_job.status <> 'queued' then
        raise exception 'Next stage job has no queued execution.' using errcode = '55000';
      end if;
      insert into public.agent_runs(
        workspace_id, session_id, agent_job_id, triggered_by_member_id,
        stage_id, stage_slug, stage_name, run_type, model_provider, model_name, status
      ) values (
        expected_workspace_id, reviewed_session.id, queued_job_id, reviewer.id,
        next_stage.id, next_stage.slug, next_stage.name, p_run_type,
        btrim(p_agent_model_provider), btrim(p_agent_model_name), 'queued'
      ) returning agent_runs.id into queued_run_id;
    end if;
  end if;

  return query select s.id, s.pipeline_id, s.current_stage_id, stage.slug, s.phase_status,
    s.workspace_id, s.linear_issue_url, s.archived_at, s.current_artifact_version, s.rejection_count,
    queued_job_id, queued_run_id, queued_job_created
  from public.sessions s join lateral internal.session_execution_stages(s) stage on stage.id = s.current_stage_id
  where s.id = reviewed_session.id;
end;
$$;


CREATE OR REPLACE FUNCTION public.apply_linear_session_transition(p_session_id uuid, p_workspace_id uuid, p_linear_issue_id text, p_expected_session_updated_at timestamp with time zone, p_expected_routing_updated_at timestamp with time zone, p_source_span_id text, p_source_started_at timestamp with time zone, p_source_state_id text, p_source_issue_updated_at timestamp with time zone, p_status_name text, p_agent_model_provider text DEFAULT NULL::text, p_agent_model_name text DEFAULT NULL::text, p_run_type text DEFAULT 'project'::text) RETURNS TABLE(outcome text, job_ids uuid[], run_ids uuid[], job_id uuid, run_id uuid)
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  s public.sessions%rowtype;
  config public.workspace_linear_routing%rowtype;
  receipt internal.session_linear_transition_receipts%rowtype;
  target public.pipeline_stages%rowtype;
  pipeline_id uuid;
  session_factory_id uuid;
  stage_routing public.factory_linear_stage_routing%rowtype;
  config_key jsonb;
  route_key text;
  candidate text;
  target_slug text;
  target_id uuid;
  prior_target_id uuid;
  normalized_name text := internal.normalize_linear_status_name(p_status_name);
  canceled_jobs uuid[] := '{}';
  canceled_runs uuid[] := '{}';
  queued_job uuid;
  queued_run uuid;
  result text := 'observed';
  initial_baseline boolean;
  code text;
  policy public.execution_policy_revisions;
  max_repairs integer;
begin
  if nullif(btrim(p_source_span_id), '') is null or nullif(btrim(p_source_state_id), '') is null
     or nullif(normalized_name, '') is null or p_source_started_at is null or p_source_issue_updated_at is null
     or p_source_started_at > p_source_issue_updated_at then
    raise exception 'A coherent Linear state span is required' using errcode = '22023';
  end if;
  select session.pipeline_id, session.factory_id into pipeline_id, session_factory_id from public.sessions session
  where session.id = p_session_id and session.workspace_id = p_workspace_id;
  if not found then return query select 'stale', canceled_jobs, canceled_runs, queued_job, queued_run; return; end if;
  perform internal.assert_workspace_accepts_work(p_workspace_id);
  perform 1 from public.pipelines pipeline where pipeline.id = pipeline_id and pipeline.workspace_id = p_workspace_id for share;
  select * into config from public.workspace_linear_routing where workspace_id = p_workspace_id for share;
  if not found then raise exception 'Linear routing configuration is missing' using errcode = '55000'; end if;
  if config.updated_at is distinct from p_expected_routing_updated_at then
    return query select 'stale', canceled_jobs, canceled_runs, queued_job, queued_run; return;
  end if;
  -- Stage targets belong to the session's factory. Every write to a factory's
  -- stage routing advances the workspace row's updated_at (see
  -- internal.advance_workspace_linear_routing_version), so the shared lock and
  -- snapshot check above also cover this read. A factory without a row uses
  -- the defaults: rework at `build`, no landing stage.
  select * into stage_routing from public.factory_linear_stage_routing routing
  where (routing.workspace_id, routing.factory_id) = (p_workspace_id, session_factory_id);
  if not found then
    stage_routing.rework_stage_slug := 'build';
  end if;
  foreach candidate in array array['backlog','todo','in_progress','in_review','rework','merging','done','canceled'] loop
    if jsonb_typeof(config.status_mappings -> candidate) is distinct from 'array'
       or jsonb_array_length(config.status_mappings -> candidate) = 0 then
      raise exception 'Linear routing configuration is invalid' using errcode = '22023';
    end if;
    if exists (select 1 from jsonb_array_elements(config.status_mappings -> candidate) value
      where jsonb_typeof(value) <> 'string' or btrim(value #>> '{}') = '') then
      raise exception 'Linear routing configuration is invalid' using errcode = '22023';
    end if;
    if route_key is null and exists (
      select 1 from jsonb_array_elements_text(config.status_mappings -> candidate) name
      where internal.normalize_linear_status_name(name) = normalized_name
    ) then route_key := candidate; end if;
  end loop;
  if route_key = 'rework' then
    target_slug := stage_routing.rework_stage_slug;
    target_id := stage_routing.rework_stage_id;
  elsif route_key in ('merging','done') then
    target_slug := stage_routing.land_stage_slug;
    target_id := stage_routing.land_stage_id;
  end if;
  config_key := jsonb_build_object('route', route_key, 'target', case
    when target_id is not null then jsonb_build_object('stageId', target_id)
    else to_jsonb(target_slug) end);
  select * into s from public.sessions
  where id = p_session_id and workspace_id = p_workspace_id for no key update;
  if s.pipeline_id is distinct from pipeline_id or s.linear_issue_id is distinct from p_linear_issue_id
     or ((s.updated_at is distinct from p_expected_session_updated_at or s.archived_at is not null)
         and not (s.archived_at is not null and route_key = 'done')) then
    return query select 'stale', canceled_jobs, canceled_runs, queued_job, queued_run; return;
  end if;
  insert into internal.session_linear_transition_receipts(session_id, baseline_at)
  values(s.id, s.created_at) on conflict do nothing;
  select * into receipt from internal.session_linear_transition_receipts where session_id = s.id;
  if receipt.source_started_at is not null and (
      p_source_started_at < receipt.source_started_at
      or p_source_issue_updated_at < receipt.issue_updated_at
      or (p_source_started_at = receipt.source_started_at and p_source_span_id <> receipt.source_span_id
          and p_source_issue_updated_at <= receipt.issue_updated_at)
    ) then
    return query select 'stale', canceled_jobs, canceled_runs, queued_job, queued_run; return;
  end if;
  if receipt.source_span_id = p_source_span_id and (receipt.source_state_id is distinct from p_source_state_id
      or receipt.source_started_at is distinct from p_source_started_at) then
    raise exception 'Linear state span identity changed' using errcode = '22023';
  end if;
  if receipt.source_span_id = p_source_span_id then
    if target_id is not null and receipt.routing_config->>'route' = route_key
      and jsonb_typeof(receipt.routing_config->'target') = 'string' then
      -- Recording a stable ID for the same stage must not re-arm the span.
      prior_target_id := (internal.resolve_linear_session_stage(s, receipt.routing_config->>'target')).id;
    end if;
    if receipt.routing_config = config_key or prior_target_id = target_id then
      update internal.session_linear_transition_receipts set issue_updated_at = p_source_issue_updated_at,
        routing_config = config_key, observed_at = now() where session_id = s.id;
      return query select 'duplicate', canceled_jobs, canceled_runs, queued_job, queued_run; return;
    end if;
  end if;
  initial_baseline := receipt.source_span_id is null and p_source_started_at <= receipt.baseline_at;
  if target_id is not null or target_slug is not null then
    if target_id is not null then
      select stage.* into target from internal.session_execution_stages(s) stage
      join public.session_selected_stages selected on selected.stage_id=stage.id and selected.session_id=s.id
      where stage.id=target_id;
    else
      target := internal.resolve_linear_session_stage(s, target_slug);
    end if;
    if target.id is null and (route_key <> 'done' or s.execute_pinned_definition or target_id is not null) then
      return query select 'missing_stage', canceled_jobs, canceled_runs, queued_job, queued_run; return;
    end if;
  end if;
  if s.archived_at is not null and target.id is not null then
    return query select 'stale', canceled_jobs, canceled_runs, queued_job, queued_run; return;
  end if;
  -- Refuse exhausted work before canceling jobs or deleting review history.
  if not initial_baseline and (target.id is not null or (route_key in('todo','in_progress') and s.phase_status in('in_progress','rejected'))) then
    code:=internal.refresh_session_execution_exhaustion(s.id,s.workspace_id);
    if code is null and route_key='rework' and s.execution_policy_revision_id is not null then
      select * into policy from public.execution_policy_revisions where id=s.execution_policy_revision_id;
      max_repairs:=(policy.requirements->>'maxRepairAttempts')::integer;
      if s.execution_repair_attempts>=max_repairs then
        code:=internal.exhaust_session_execution(s.id,'repair_attempts',s.execution_repair_attempts+1,max_repairs);
      end if;
    end if;
    if code is not null then
      update internal.session_linear_transition_receipts set source_span_id=p_source_span_id,
        source_started_at=p_source_started_at,source_state_id=p_source_state_id,
        issue_updated_at=p_source_issue_updated_at,routing_config=config_key,observed_at=now()
      where session_id=s.id;
      return query select 'exhausted',canceled_jobs,canceled_runs,queued_job,queued_run;
      return;
    end if;
  end if;
  if route_key = 'canceled' or (route_key = 'done' and target.id is null) then
    select archived.job_ids, archived.run_ids into canceled_jobs, canceled_runs
    from public.archive_session_job_attempts(s.id, s.workspace_id,
      'Linear issue moved to "' || p_status_name || '".', route_key = 'done') archived;
    result := case when route_key = 'done' then 'completed' else 'archived' end;
  elsif not initial_baseline and target.id is not null then
    begin
      select canceled.job_ids, canceled.run_ids into canceled_jobs, canceled_runs
      from public.cancel_session_job_attempts(s.id, s.workspace_id,
        'Linear issue moved to "' || p_status_name || '".', null, false) canceled;
      delete from public.session_artifact_feedback feedback using internal.session_execution_stages(s) stage
      where feedback.session_id = s.id and feedback.stage_id = stage.id
        and stage.pipeline_id = s.pipeline_id and stage.position >= target.position;
      delete from public.session_phase_completions completion using internal.session_execution_stages(s) stage
      where completion.session_id = s.id and completion.stage_id = stage.id
        and stage.pipeline_id = s.pipeline_id and stage.position >= target.position;
      update public.sessions set current_stage_id = target.id, current_artifact_id = null,
        current_artifact_version = coalesce((select max(version) from public.session_artifacts
          where session_id = s.id and stage_id = target.id), 0),
        phase_status = 'rejected', rejection_count = 0 where id = s.id;
      select queued.job_id, queued.run_id into queued_job, queued_run
      from public.enqueue_session_job_with_run(s.id,s.workspace_id,target.id,null,
        case when route_key='rework' then 'manual_retry'::public.agent_trigger_type else 'assignment'::public.agent_trigger_type end,
        p_agent_model_provider,p_agent_model_name,p_run_type) queued;
      if queued_job is null then raise exception 'Linear execution budget admission refused' using errcode='P429B'; end if;
      if queued_run is null then raise exception 'Linear replacement needs an atomic queued run' using errcode = '55000'; end if;
      result := 'routed';
    exception when sqlstate 'P429B' then
      -- The inner subtransaction restores the original stage, feedback,
      -- completions and active work. Recompute and persist the reason outside it.
      canceled_jobs:='{}'; canceled_runs:='{}'; queued_job:=null; queued_run:=null;
      code:=internal.refresh_session_execution_exhaustion(s.id,s.workspace_id);
      if code is null and route_key='rework' and s.execution_policy_revision_id is not null then
        select * into policy from public.execution_policy_revisions where id=s.execution_policy_revision_id;
        max_repairs:=(policy.requirements->>'maxRepairAttempts')::integer;
        if s.execution_repair_attempts>=max_repairs then
          code:=internal.exhaust_session_execution(s.id,'repair_attempts',s.execution_repair_attempts+1,max_repairs);
        end if;
      end if;
      if code is null then raise; end if;
      result := 'exhausted';
    end;
  elsif not initial_baseline and route_key in ('todo','in_progress')
      and s.phase_status in ('in_progress','rejected') then
    select queued.job_id, queued.run_id into queued_job, queued_run
    from public.enqueue_session_job_with_run(s.id,s.workspace_id,s.current_stage_id,null,'manual_retry',
      p_agent_model_provider,p_agent_model_name,p_run_type) queued;
    result := case when queued_job is null then 'exhausted' else 'queued' end;
  end if;
  update internal.session_linear_transition_receipts set source_span_id = p_source_span_id,
    source_started_at = p_source_started_at, source_state_id = p_source_state_id,
    issue_updated_at = p_source_issue_updated_at, routing_config = config_key, observed_at = now()
  where session_id = s.id;
  return query select result, canceled_jobs, canceled_runs, queued_job, queued_run;
end;
$$;


CREATE OR REPLACE FUNCTION public.rewrite_default_pipeline(target_workspace_id uuid, pipeline_name text, stage_payload jsonb, operating_rules_md text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  target_pipeline_id uuid;
  duplicate_stage_ids uuid[];
  duplicate_stage_slugs text[];
  archived_stage_slug_conflicts text[];
  invalid_member_ids uuid[];
  existing_stage_count integer;
begin
  if coalesce(jsonb_typeof(stage_payload), '') <> 'array'
     or jsonb_array_length(stage_payload) = 0 then
    return jsonb_build_object(
      'ok', false,
      'error_code', 'invalid_stage_payload'
    );
  end if;

  select p.id
  into target_pipeline_id
  from public.pipelines p
  where p.workspace_id = target_workspace_id
    and p.is_default = true
  for update;

  if target_pipeline_id is null then
    return jsonb_build_object(
      'ok', false,
      'error_code', 'pipeline_not_found'
    );
  end if;

  with input_stages as (
    select nullif(payload.stage ->> 'id', '')::uuid as id
    from jsonb_array_elements(stage_payload) with ordinality as payload(stage, ordinality)
  )
  select coalesce(array_agg(duplicate_ids.id order by duplicate_ids.id), '{}'::uuid[])
  into duplicate_stage_ids
  from (
    select i.id
    from input_stages i
    where i.id is not null
    group by i.id
    having count(*) > 1
  ) duplicate_ids;

  if cardinality(duplicate_stage_ids) > 0 then
    return jsonb_build_object(
      'ok', false,
      'error_code', 'duplicate_stage_id',
      'duplicate_stage_ids', to_jsonb(duplicate_stage_ids)
    );
  end if;

  with input_stages as (
    select payload.stage ->> 'slug' as slug
    from jsonb_array_elements(stage_payload) with ordinality as payload(stage, ordinality)
  )
  select coalesce(array_agg(duplicate_slugs.slug order by duplicate_slugs.slug), '{}'::text[])
  into duplicate_stage_slugs
  from (
    select i.slug
    from input_stages i
    group by i.slug
    having count(*) > 1
  ) duplicate_slugs;

  if cardinality(duplicate_stage_slugs) > 0 then
    return jsonb_build_object(
      'ok', false,
      'error_code', 'duplicate_stage_slug',
      'duplicate_stage_slugs', to_jsonb(duplicate_stage_slugs)
    );
  end if;

  -- Archived slugs remain reserved because artifacts and prompt variables use
  -- slug snapshots. The archived row must be restored rather than duplicated.
  with input_stages as (
    select
      nullif(payload.stage ->> 'id', '')::uuid as id,
      payload.stage ->> 'slug' as slug
    from jsonb_array_elements(stage_payload) with ordinality as payload(stage, ordinality)
  )
  select coalesce(array_agg(distinct ps.slug order by ps.slug), '{}'::text[])
  into archived_stage_slug_conflicts
  from public.pipeline_stages ps
  join input_stages i on i.slug = ps.slug
  where ps.pipeline_id = target_pipeline_id
    and i.id is distinct from ps.id
    -- A submitted durable row may release its old slug in the same rewrite
    -- (for example an atomic slug swap). Every other existing owner is either
    -- already archived or will be archived by this payload and must be restored.
    and not exists (
      select 1
      from input_stages owner
      where owner.id = ps.id
        and owner.slug is distinct from ps.slug
    );

  if cardinality(archived_stage_slug_conflicts) > 0 then
    return jsonb_build_object(
      'ok', false,
      'error_code', 'archived_stage_slug_conflict',
      'archived_stage_slugs', to_jsonb(archived_stage_slug_conflicts)
    );
  end if;

  -- Lock referenced membership rows until the stage rewrite commits. Member
  -- removal takes pipeline locks first, matching this pipeline -> member order.
  perform wm.id
  from public.workspace_members wm
  where wm.workspace_id = target_workspace_id
    and wm.id in (
      select ids.member_id::uuid
      from jsonb_array_elements(stage_payload) payload(stage)
      cross join lateral jsonb_array_elements_text(
        coalesce(payload.stage -> 'approverMemberIds', '[]'::jsonb)
      ) ids(member_id)
    )
  order by wm.id
  for share;

  with input_stages as (
    select array(
      select ids.member_id::uuid
      from jsonb_array_elements_text(
        coalesce(payload.stage -> 'approverMemberIds', '[]'::jsonb)
      ) with ordinality as ids(member_id, member_ordinality)
      order by ids.member_ordinality
    )::uuid[] as approver_member_ids
    from jsonb_array_elements(stage_payload) with ordinality as payload(stage, ordinality)
  )
  select coalesce(array_agg(distinct ids.member_id order by ids.member_id), '{}'::uuid[])
  into invalid_member_ids
  from (
    select unnest(i.approver_member_ids) as member_id
    from input_stages i
  ) ids
  where not exists (
    select 1
    from public.workspace_members wm
    where wm.id = ids.member_id
      and wm.workspace_id = target_workspace_id
      and wm.kind = 'human'
      and wm.is_active
  );

  if cardinality(invalid_member_ids) > 0 then
    return jsonb_build_object(
      'ok', false,
      'error_code', 'unknown_approver_member_ids',
      'invalid_approver_member_ids', to_jsonb(invalid_member_ids)
    );
  end if;

  select count(*)::integer
  into existing_stage_count
  from public.pipeline_stages ps
  where ps.pipeline_id = target_pipeline_id;

  set constraints
    public.pipeline_stages_pipeline_slug_unique,
    public.pipeline_stages_pipeline_position_unique
    deferred;

  update public.pipelines p
  set
    name = coalesce(pipeline_name, 'Default'),
    operating_rules_md = coalesce(
      rewrite_default_pipeline.operating_rules_md,
      p.operating_rules_md
    )
  where p.id = target_pipeline_id;

  -- Archive every omitted row, preserving its original timestamp and position.
  with input_stages as (
    select nullif(payload.stage ->> 'id', '')::uuid as id
    from jsonb_array_elements(stage_payload) with ordinality as payload(stage, ordinality)
  )
  update public.pipeline_stages ps
  set archived_at = coalesce(ps.archived_at, statement_timestamp())
  where ps.pipeline_id = target_pipeline_id
    and not exists (
      select 1
      from input_stages i
      where i.id = ps.id
    );

  with input_stages as (
    select
      payload.ordinality::integer as input_index,
      nullif(payload.stage ->> 'id', '')::uuid as id,
      payload.stage ->> 'slug' as slug,
      payload.stage ->> 'name' as name,
      coalesce(payload.stage ->> 'description', '') as description,
      coalesce(payload.stage ->> 'promptTemplateMd', '') as prompt_template_md,
      array(
        select ids.member_id::uuid
        from jsonb_array_elements_text(
          coalesce(payload.stage -> 'approverMemberIds', '[]'::jsonb)
        ) with ordinality as ids(member_id, member_ordinality)
        order by ids.member_ordinality
      )::uuid[] as approver_member_ids
    from jsonb_array_elements(stage_payload) with ordinality as payload(stage, ordinality)
  )
  update public.pipeline_stages ps
  set
    approver_member_ids = i.approver_member_ids,
    archived_at = null,
    description = i.description,
    name = i.name,
    prompt_template_md = i.prompt_template_md,
    slug = i.slug
  from input_stages i
  where ps.id = i.id
    and ps.pipeline_id = target_pipeline_id;

  -- New stages start beyond the old range and receive their final slot below.
  with input_stages as (
    select
      payload.ordinality::integer as input_index,
      nullif(payload.stage ->> 'id', '')::uuid as id,
      payload.stage ->> 'slug' as slug,
      payload.stage ->> 'name' as name,
      coalesce(payload.stage ->> 'description', '') as description,
      coalesce(payload.stage ->> 'promptTemplateMd', '') as prompt_template_md,
      array(
        select ids.member_id::uuid
        from jsonb_array_elements_text(
          coalesce(payload.stage -> 'approverMemberIds', '[]'::jsonb)
        ) with ordinality as ids(member_id, member_ordinality)
        order by ids.member_ordinality
      )::uuid[] as approver_member_ids
    from jsonb_array_elements(stage_payload) with ordinality as payload(stage, ordinality)
  )
  insert into public.pipeline_stages (
    pipeline_id,
    workspace_id,
    position,
    slug,
    name,
    description,
    prompt_template_md,
    approver_member_ids,
    archived_at
  )
  select
    target_pipeline_id,
    target_workspace_id,
    existing_stage_count + i.input_index,
    i.slug,
    i.name,
    i.description,
    i.prompt_template_md,
    i.approver_member_ids,
    null
  from input_stages i
  where i.id is null
    or not exists (
      select 1
      from public.pipeline_stages ps
      where ps.id = i.id
        and ps.pipeline_id = target_pipeline_id
    );

  -- Fill every non-reserved position with active rows in payload order.
  with input_stages as (
    select
      payload.ordinality::integer as input_index,
      nullif(payload.stage ->> 'id', '')::uuid as id,
      payload.stage ->> 'slug' as slug
    from jsonb_array_elements(stage_payload) with ordinality as payload(stage, ordinality)
  ),
  active_rows as (
    select ps.id, i.input_index
    from input_stages i
    join public.pipeline_stages ps
      on ps.pipeline_id = target_pipeline_id
     and ps.archived_at is null
     and (
       ps.id = i.id
       or (
         (i.id is null or not exists (
           select 1
           from public.pipeline_stages known
           where known.id = i.id
             and known.pipeline_id = target_pipeline_id
         ))
         and ps.slug = i.slug
       )
     )
  ),
  available_slots as (
    select
      slot.position,
      row_number() over (order by slot.position)::integer as input_index
    from generate_series(
      1,
      (select count(*)::integer from public.pipeline_stages where pipeline_id = target_pipeline_id)
    ) as slot(position)
    where not exists (
      select 1
      from public.pipeline_stages archived
      where archived.pipeline_id = target_pipeline_id
        and archived.archived_at is not null
        and archived.position = slot.position
    )
  )
  update public.pipeline_stages ps
  set position = slots.position
  from active_rows active
  join available_slots slots on slots.input_index = active.input_index
  where ps.id = active.id;

  -- Linear routes are stored by slug rather than stage id. If an archived
  -- stage was a route target, move that route to the nearest surviving stage,
  -- preferring the previous stage when candidates are equally distant. This
  -- keeps the routing update atomic with archival and preserves unaffected
  -- route targets. The targets belong to the default pipeline's factory. Lock
  -- the workspace routing row first, the order every routing writer uses.
  perform 1 from public.workspace_linear_routing config
  where config.workspace_id = target_workspace_id for no key update;

  update public.factory_linear_stage_routing routing
  set rework_stage_slug = coalesce(
    (
      select candidate.slug
      from public.pipeline_stages candidate
      left join public.pipeline_stages referenced
        on referenced.pipeline_id = target_pipeline_id
       and referenced.slug = routing.rework_stage_slug
      where candidate.pipeline_id = target_pipeline_id
        and candidate.archived_at is null
      order by
        abs(candidate.position - coalesce(referenced.position, candidate.position)),
        case when candidate.position < referenced.position then 0 else 1 end,
        candidate.position
      limit 1
    ),
    routing.rework_stage_slug
  )
  where routing.workspace_id = target_workspace_id
    and routing.factory_id = (select pipeline.factory_id from public.pipelines pipeline where pipeline.id = target_pipeline_id)
    and routing.rework_stage_slug is not null
    and not exists (
      select 1
      from public.pipeline_stages active
      where active.pipeline_id = target_pipeline_id
        and active.archived_at is null
        and active.slug = routing.rework_stage_slug
    );

  update public.factory_linear_stage_routing routing
  set land_stage_slug = coalesce(
    (
      select candidate.slug
      from public.pipeline_stages candidate
      left join public.pipeline_stages referenced
        on referenced.pipeline_id = target_pipeline_id
       and referenced.slug = routing.land_stage_slug
      where candidate.pipeline_id = target_pipeline_id
        and candidate.archived_at is null
      order by
        abs(candidate.position - coalesce(referenced.position, candidate.position)),
        case when candidate.position < referenced.position then 0 else 1 end,
        candidate.position
      limit 1
    ),
    routing.land_stage_slug
  )
  where routing.workspace_id = target_workspace_id
    and routing.factory_id = (select pipeline.factory_id from public.pipelines pipeline where pipeline.id = target_pipeline_id)
    and routing.land_stage_slug is not null
    and not exists (
      select 1
      from public.pipeline_stages active
      where active.pipeline_id = target_pipeline_id
        and active.archived_at is null
        and active.slug = routing.land_stage_slug
    );

  return jsonb_build_object('ok', true);
end;
$$;

