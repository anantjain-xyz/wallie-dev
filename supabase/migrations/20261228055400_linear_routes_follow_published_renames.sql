-- Migration: linear_routes_follow_published_renames
--
-- A Linear Rework or landing route holds a stage ID only after someone saves the
-- factory's stage routing against a published definition. Until then it holds a
-- slug, `build` for a new factory. Publishing a definition that renames that
-- stage left the slug behind, and Linear Rework then did nothing.
--
-- Activating a definition now records the ID and new slug of a routed stage that
-- the definition renames. Routes that already hold an ID, or whose slug still
-- names the same stage, are unchanged. Routes left behind earlier are repaired
-- once. A slug that never named a stage stays as it is, and the stage routing
-- form reports it.

set lock_timeout = '5s';

-- The stage that had this slug in the earlier definition, where the later one
-- gives it another slug.
create function internal.renamed_definition_stage(p_earlier jsonb, p_later jsonb, p_slug text)
returns table(stage_id uuid, slug text)
language sql immutable
set search_path to ''
as $$
  select later.stage_id::uuid, later.slug
  from internal.factory_definition_stage_slugs(p_earlier) earlier
  join internal.factory_definition_stage_slugs(p_later) later on later.stage_id = earlier.stage_id
  where earlier.slug = p_slug and later.slug <> p_slug
$$;
revoke all on function internal.renamed_definition_stage(jsonb, jsonb, text) from public;

create function internal.follow_renamed_linear_stages() returns trigger
language plpgsql security definer set search_path to '' as $$
declare
  routing public.factory_linear_stage_routing;
  definition jsonb;
  previous jsonb;
  rework record;
  land record;
begin
  select * into routing from public.factory_linear_stage_routing stored
  where (stored.workspace_id, stored.factory_id) = (new.workspace_id, new.factory_id)
    and (stored.rework_stage_id is null or (stored.land_stage_id is null and stored.land_stage_slug is not null));
  if not found then return null; end if;

  select revision.definition_json::jsonb into definition from public.factory_definition_revisions revision
  where (revision.workspace_id, revision.factory_id, revision.id) = (new.workspace_id, new.factory_id, new.revision_id);
  select revision.definition_json::jsonb into previous from public.factory_definition_activations activation
  join public.factory_definition_revisions revision
    on (revision.workspace_id, revision.factory_id, revision.id) =
      (activation.workspace_id, activation.factory_id, activation.revision_id)
  where (activation.workspace_id, activation.factory_id) = (new.workspace_id, new.factory_id)
    and activation.activation_number < new.activation_number
  order by activation.activation_number desc limit 1;
  if previous->>'pipelineId' is distinct from definition->>'pipelineId' then
    -- The first definition replaces the live stages.
    select jsonb_build_object('stages', jsonb_agg(jsonb_build_object('id', stage.id, 'slug', stage.slug))) into previous
    from public.pipeline_stages stage
    where (stage.workspace_id, stage.pipeline_id) = (new.workspace_id, (definition->>'pipelineId')::uuid);
  end if;

  -- Every routing writer locks the workspace routing row before a factory row.
  -- Read the route again under that lock: a save may have replaced it.
  perform 1 from public.workspace_linear_routing config
  where config.workspace_id = new.workspace_id for no key update;
  select * into routing from public.factory_linear_stage_routing stored
  where (stored.workspace_id, stored.factory_id) = (new.workspace_id, new.factory_id);
  select * into rework from internal.renamed_definition_stage(previous, definition, routing.rework_stage_slug)
  where routing.rework_stage_id is null;
  select * into land from internal.renamed_definition_stage(previous, definition, routing.land_stage_slug)
  where routing.land_stage_id is null;
  if rework.stage_id is null and land.stage_id is null then return null; end if;

  update public.factory_linear_stage_routing stored
  set rework_stage_id = coalesce(rework.stage_id, stored.rework_stage_id),
    rework_stage_slug = coalesce(rework.slug, stored.rework_stage_slug),
    land_stage_id = coalesce(land.stage_id, stored.land_stage_id),
    land_stage_slug = coalesce(land.slug, stored.land_stage_slug)
  where (stored.workspace_id, stored.factory_id) = (new.workspace_id, new.factory_id);
  return null;
end;
$$;
revoke all on function internal.follow_renamed_linear_stages() from public;

create trigger factory_definition_activations_follow_renamed_linear_stages
  after insert on public.factory_definition_activations
  for each row execute function internal.follow_renamed_linear_stages();

-- Routes left behind before this migration: the slug names no stage of the active
-- definition. The newest earlier definition that used the slug says which stage it
-- meant, or else the live stage that the first definition renamed.
do $$
declare
  repair record;
begin
  for repair in
    with active as (
      select distinct on (activation.workspace_id, activation.factory_id)
        activation.workspace_id, activation.factory_id, revision.definition_json::jsonb as definition
      from public.factory_definition_activations activation
      join public.factory_definition_revisions revision
        on (revision.workspace_id, revision.factory_id, revision.id) =
          (activation.workspace_id, activation.factory_id, activation.revision_id)
      join public.factory_linear_stage_routing routing
        on (routing.workspace_id, routing.factory_id) = (activation.workspace_id, activation.factory_id)
        and (routing.rework_stage_id is null or (routing.land_stage_id is null and routing.land_stage_slug is not null))
      order by activation.workspace_id, activation.factory_id, activation.activation_number desc
    ), stale as (
      select active.*, target.is_rework, target.slug
      from active
      join public.factory_linear_stage_routing routing
        on (routing.workspace_id, routing.factory_id) = (active.workspace_id, active.factory_id)
      cross join lateral (values
        (true, routing.rework_stage_slug, routing.rework_stage_id),
        (false, routing.land_stage_slug, routing.land_stage_id)
      ) target(is_rework, slug, stage_id)
      where target.stage_id is null and target.slug is not null
        and not exists (select 1 from jsonb_array_elements(active.definition->'stages') stage
          where stage->>'slug' = target.slug)
    )
    select stale.workspace_id, stale.factory_id, stale.is_rework, renamed.stage_id, renamed.slug
    from stale
    cross join lateral (
      select candidate.definition from (
        (
          select 1 as preference, revision.definition_json::jsonb as definition
          from public.factory_definition_activations activation
          join public.factory_definition_revisions revision
            on (revision.workspace_id, revision.factory_id, revision.id) =
              (activation.workspace_id, activation.factory_id, activation.revision_id)
          where (activation.workspace_id, activation.factory_id) = (stale.workspace_id, stale.factory_id)
            and revision.definition_json::jsonb->>'pipelineId' = stale.definition->>'pipelineId'
            and exists (select 1 from internal.factory_definition_stage_slugs(revision.definition_json::jsonb) named
              where named.slug = stale.slug)
          order by activation.activation_number desc limit 1
        )
        union all
        select 2, jsonb_build_object('stages', jsonb_build_array(jsonb_build_object('id', live.id, 'slug', live.slug)))
        from public.pipeline_stages live
        where (live.workspace_id, live.pipeline_id, live.slug) =
          (stale.workspace_id, (stale.definition->>'pipelineId')::uuid, stale.slug)
      ) candidate order by candidate.preference limit 1
    ) earlier
    cross join lateral internal.renamed_definition_stage(earlier.definition, stale.definition, stale.slug) renamed
    order by stale.workspace_id, stale.factory_id
  loop
    perform 1 from public.workspace_linear_routing config
    where config.workspace_id = repair.workspace_id for no key update;
    if repair.is_rework then
      update public.factory_linear_stage_routing stored
      set rework_stage_id = repair.stage_id, rework_stage_slug = repair.slug
      where (stored.workspace_id, stored.factory_id) = (repair.workspace_id, repair.factory_id)
        and stored.rework_stage_id is null;
    else
      update public.factory_linear_stage_routing stored
      set land_stage_id = repair.stage_id, land_stage_slug = repair.slug
      where (stored.workspace_id, stored.factory_id) = (repair.workspace_id, repair.factory_id)
        and stored.land_stage_id is null;
    end if;
  end loop;
end;
$$;
