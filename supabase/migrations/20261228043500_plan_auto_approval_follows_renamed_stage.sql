-- Migration: plan_auto_approval_follows_renamed_stage
--
-- A session can approve its plan stage automatically. The plan stage was found
-- by the slug 'plan', so renaming that slug took the option away.
--
-- `public.renamed_plan_stages` now remembers the stage that last had that slug,
-- for each pipeline in which no stage has it any more. A stage with the slug
-- 'plan' is still the plan stage and removes the record, so a pipeline never has
-- two. A stage that never had the slug is never recorded.
--
-- Two triggers keep it current: saving live stages, and activating a factory
-- definition. Once a factory has a definition, new sessions run that definition,
-- so its stages decide and the live rows no longer count.
--
-- Stages renamed before this migration are found in the earlier definitions of
-- the factory, the live row a first definition renamed, or a plan the stage wrote.
--
-- `internal.pin_session_auto_approve_plan_stage` is its previous definition
-- except for how it selects plan_stage.

set lock_timeout = '5s';

create table public.renamed_plan_stages (
  pipeline_id uuid primary key references public.pipelines(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  stage_id uuid not null references public.pipeline_stages(id) on delete cascade
);

comment on table public.renamed_plan_stages is
  'The plan stage of a pipeline in which no stage has the slug ''plan'' any more: the stage that had it last. Written only by the triggers on pipeline_stages and factory_definition_activations.';

create index renamed_plan_stages_workspace_idx on public.renamed_plan_stages (workspace_id);
create index renamed_plan_stages_stage_idx on public.renamed_plan_stages (stage_id);

alter table public.renamed_plan_stages enable row level security;

revoke all on table public.renamed_plan_stages from public, anon, authenticated, service_role;
grant select on table public.renamed_plan_stages to authenticated;

create policy renamed_plan_stages_select_membership on public.renamed_plan_stages
  for select to authenticated using (
    (
      select pipeline.factory_id
      from public.pipelines pipeline
      where pipeline.id = renamed_plan_stages.pipeline_id
    ) = any ((select internal.current_user_factory_ids())::uuid[])
  );

create function internal.enforce_renamed_plan_stage_refs() returns trigger
language plpgsql set search_path to '' as $$
begin
  if not exists (
    select 1 from public.pipeline_stages stage
    where (stage.id, stage.pipeline_id, stage.workspace_id) = (new.stage_id, new.pipeline_id, new.workspace_id)
  ) then
    raise exception 'The renamed plan stage must belong to its pipeline and workspace'
      using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function internal.enforce_renamed_plan_stage_refs() from public;

create trigger renamed_plan_stages_enforce_refs
  before insert or update on public.renamed_plan_stages
  for each row execute function internal.enforce_renamed_plan_stage_refs();

create function internal.track_renamed_plan_stage() returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  if tg_op = 'UPDATE' and new.slug = old.slug then return null; end if;
  if new.slug <> 'plan' and (tg_op = 'INSERT' or old.slug <> 'plan') then return null; end if;
  if exists (
    select 1 from public.pipelines pipeline
    join public.factory_definition_activations activation
      on (activation.workspace_id, activation.factory_id) = (pipeline.workspace_id, pipeline.factory_id)
    where pipeline.id = new.pipeline_id
  ) then
    return null;
  end if;

  if new.slug = 'plan' then
    delete from public.renamed_plan_stages renamed where renamed.pipeline_id = new.pipeline_id;
  elsif not exists (
    -- One save can hand the slug to another stage.
    select 1 from public.pipeline_stages stage
    where stage.pipeline_id = new.pipeline_id and stage.slug = 'plan'
  ) then
    insert into public.renamed_plan_stages (pipeline_id, workspace_id, stage_id)
    values (new.pipeline_id, new.workspace_id, new.id)
    on conflict (pipeline_id) do update set stage_id = excluded.stage_id;
  end if;
  return null;
end;
$$;
revoke all on function internal.track_renamed_plan_stage() from public;

create trigger pipeline_stages_track_renamed_plan
  after insert or update of slug on public.pipeline_stages
  for each row execute function internal.track_renamed_plan_stage();

create function internal.track_renamed_definition_plan_stage() returns trigger
language plpgsql security definer set search_path to '' as $$
declare
  definition jsonb;
  previous jsonb;
  target_pipeline_id uuid;
begin
  select revision.definition_json::jsonb into definition from public.factory_definition_revisions revision
  where (revision.workspace_id, revision.factory_id, revision.id) = (new.workspace_id, new.factory_id, new.revision_id);
  target_pipeline_id := (definition->>'pipelineId')::uuid;

  if exists (select 1 from internal.factory_definition_stage_slugs(definition) stage where stage.slug = 'plan') then
    delete from public.renamed_plan_stages renamed where renamed.pipeline_id = target_pipeline_id;
    return null;
  end if;

  select revision.definition_json::jsonb into previous from public.factory_definition_activations activation
  join public.factory_definition_revisions revision
    on (revision.workspace_id, revision.factory_id, revision.id) =
      (activation.workspace_id, activation.factory_id, activation.revision_id)
  where (activation.workspace_id, activation.factory_id) = (new.workspace_id, new.factory_id)
    and activation.activation_number < new.activation_number
  order by activation.activation_number desc limit 1;

  -- The first definition replaces the live stages.
  insert into public.renamed_plan_stages (pipeline_id, workspace_id, stage_id)
  select stage.pipeline_id, stage.workspace_id, stage.id from public.pipeline_stages stage
  where (stage.workspace_id, stage.pipeline_id) = (new.workspace_id, target_pipeline_id)
    and case when (previous->>'pipelineId')::uuid = target_pipeline_id then stage.id = (
        select named.stage_id::uuid from internal.factory_definition_stage_slugs(previous) named where named.slug = 'plan')
      else stage.slug = 'plan' end
  on conflict (pipeline_id) do update set stage_id = excluded.stage_id;
  return null;
end;
$$;
revoke all on function internal.track_renamed_definition_plan_stage() from public;

create trigger factory_definition_activations_track_renamed_plan
  after insert on public.factory_definition_activations
  for each row execute function internal.track_renamed_definition_plan_stage();

insert into public.renamed_plan_stages (pipeline_id, workspace_id, stage_id)
select pipeline.id, pipeline.workspace_id, stage.id
from public.pipelines pipeline
left join lateral (
  select latest.definition from (
    select revision.definition_json::jsonb as definition
    from public.factory_definition_activations activation
    join public.factory_definition_revisions revision
      on (revision.workspace_id, revision.factory_id, revision.id) =
        (activation.workspace_id, activation.factory_id, activation.revision_id)
    where (activation.workspace_id, activation.factory_id) = (pipeline.workspace_id, pipeline.factory_id)
    order by activation.activation_number desc limit 1
  ) latest
  where (latest.definition->>'pipelineId')::uuid = pipeline.id
) active on true
cross join lateral (
  select candidate.stage_id from (
    (
      select 1 as preference, named.stage_id::uuid as stage_id
      from public.factory_definition_activations activation
      join public.factory_definition_revisions revision
        on (revision.workspace_id, revision.factory_id, revision.id) =
          (activation.workspace_id, activation.factory_id, activation.revision_id)
      cross join lateral internal.factory_definition_stage_slugs(revision.definition_json::jsonb) named
      where (activation.workspace_id, activation.factory_id) = (pipeline.workspace_id, pipeline.factory_id)
        and (revision.definition_json::jsonb->>'pipelineId')::uuid = pipeline.id
        and named.slug = 'plan'
      order by activation.activation_number desc limit 1
    )
    union all
    -- Only a row unchanged since the first definition: a later live edit can give
    -- the slug to a stage that was never the plan.
    select 2, live.id from public.pipeline_stages live
    where live.pipeline_id = pipeline.id and live.slug = 'plan'
      and live.updated_at <= (
        select activation.created_at from public.factory_definition_activations activation
        where (activation.workspace_id, activation.factory_id) = (pipeline.workspace_id, pipeline.factory_id)
        order by activation.activation_number limit 1
      )
    union all
    (
      select 3, artifact.stage_id from public.pipeline_stages live
      join public.session_artifacts artifact on artifact.stage_id = live.id
      where live.pipeline_id = pipeline.id and artifact.stage_slug = 'plan'
      order by artifact.created_at desc, artifact.id desc limit 1
    )
  ) candidate
  order by candidate.preference limit 1
) was_plan
join public.pipeline_stages stage on (stage.id, stage.pipeline_id) = (was_plan.stage_id, pipeline.id)
where not case when active.definition is null then exists (
    select 1 from public.pipeline_stages live where live.pipeline_id = pipeline.id and live.slug = 'plan')
  else exists (
    select 1 from internal.factory_definition_stage_slugs(active.definition) named where named.slug = 'plan')
  end;

CREATE OR REPLACE FUNCTION internal.pin_session_auto_approve_plan_stage(p_session public.sessions, p_actor_member_id uuid) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  plan_stage public.pipeline_stages;
  actor public.workspace_members;
begin
  -- Find the plan stage before checking that it is selected: leaving it out must
  -- not make another stage the plan.
  select stage.* into plan_stage
  from internal.session_execution_stages(p_session) stage
  where stage.slug = 'plan' or exists (
    select 1 from public.renamed_plan_stages renamed
    where (renamed.pipeline_id, renamed.stage_id) = (p_session.pipeline_id, stage.id)
  )
  order by stage.slug = 'plan' desc
  limit 1;
  if plan_stage.id is null or not exists (
    select 1 from public.session_selected_stages selected
    where (selected.session_id, selected.workspace_id, selected.stage_id) =
      (p_session.id, p_session.workspace_id, plan_stage.id)
  ) then
    raise exception 'Select a plan stage to auto-approve.' using errcode = 'PT422';
  end if;

  select member.* into actor from public.workspace_members member
  where (member.workspace_id, member.id) = (p_session.workspace_id, p_actor_member_id)
    and member.kind = 'human' and member.is_active;
  if not found then
    raise exception 'An active workspace member must authorize plan auto-approval.' using errcode = '42501';
  end if;
  if not (plan_stage.anyone_can_approve
    or coalesce(cardinality(plan_stage.approver_member_ids), 0) > 0
      and p_actor_member_id = any(plan_stage.approver_member_ids)
    or coalesce(cardinality(plan_stage.approver_member_ids), 0) = 0
      and actor.role in ('owner', 'admin')) then
    raise exception 'This member is not authorized to approve the plan stage.' using errcode = '42501';
  end if;

  update public.sessions session
  set auto_approve_plan_stage_id = plan_stage.id
  where session.id = p_session.id;
end;
$$;
