-- Migration: bot_artifacts_follow_renamed_stages
--
-- The bot's read_artifact tool grouped and selected a session's artifacts by
-- the slug recorded with each one. A stage's slug can change, so after a rename
-- the tool listed the stage twice and could not find its earlier versions under
-- the new slug. It now groups by the stage itself and names it by its current
-- slug. The signature and the shape of the result do not change.

set lock_timeout = '5s';

create or replace function public.get_bot_owner_artifact(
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
  requested_slug text := nullif(btrim(left(p_stage_slug, 200)), '');
  chosen_id uuid;
  chosen_slug text;
  chosen_name text;
  chosen public.session_artifacts;
  full_body text;
  body text;
  stage_list jsonb;
  stages_more boolean;
  version_list jsonb;
  versions_more boolean;
begin
  owner := internal.bot_turn_owner(p_turn_id, p_attempt_id, p_lease_id);
  if p_version is not null and p_version < 1 then
    raise exception 'An artifact version is a positive integer.' using errcode = '22023';
  end if;
  target := internal.bot_owner_session(owner, p_session_number, p_session_id);
  if target.id is null then
    return null;
  end if;

  with execution_stages as materialized (
    select stage.id, stage.slug, stage.name, stage.position from internal.session_execution_stages(target) stage
  ), resolved as materialized (
    -- An artifact without a stage id belongs to the stage whose artifact in this
    -- session has the same recorded slug, else to the stage with that slug now.
    select artifact.id, artifact.version, artifact.created_at, artifact.stage_slug as recorded_slug,
      coalesce(stage.slug, artifact.stage_slug) as slug, stage.name, stage.position,
      coalesce(stage.id::text, known.stage_id::text, 'slug:' || artifact.stage_slug) as stage_key
    from public.session_artifacts artifact
    cross join lateral (
      select coalesce(artifact.stage_id, (
        select sibling.stage_id from public.session_artifacts sibling
        where (sibling.workspace_id, sibling.session_id, sibling.stage_slug) =
            (artifact.workspace_id, artifact.session_id, artifact.stage_slug)
          and sibling.stage_id is not null
        order by sibling.version, sibling.id
        limit 1
      )) as stage_id
    ) known
    left join execution_stages stage
      on stage.id = known.stage_id or (known.stage_id is null and stage.slug = artifact.stage_slug)
    where (artifact.workspace_id, artifact.session_id) = (target.workspace_id, target.id)
  ), ranked as (
    select resolved.*, row_number() over (
      partition by resolved.stage_key
      order by resolved.version desc, (resolved.id = target.current_artifact_id) desc nulls last,
        resolved.created_at desc, resolved.id desc
    ) as stage_rn
    from resolved
  ), selected as (
    -- A slug names the stage that has it now. A slug from before a rename finds
    -- the renamed stage, unless another stage has taken it.
    select ranked.stage_key from ranked
    where requested_slug is null or ranked.slug = requested_slug
      or (ranked.recorded_slug = requested_slug
        and not exists (select 1 from execution_stages stage where stage.slug = requested_slug))
    order by (requested_slug is null and ranked.id = target.current_artifact_id) desc nulls last,
      (requested_slug is null and ranked.stage_key = target.current_stage_id::text) desc nulls last,
      (ranked.slug = requested_slug) desc nulls last,
      ranked.created_at desc, ranked.version desc, ranked.id desc
    limit 1
  ), listed as (
    select ranked.* from ranked join selected on selected.stage_key = ranked.stage_key
  ), grouped as (
    select newest.slug, newest.name, newest.version, totals.version_count, totals.latest_at,
      row_number() over (order by newest.position nulls last, totals.latest_at, newest.slug, newest.stage_key) as rn
    from ranked newest
    join (
      select resolved.stage_key, count(*) as version_count, max(resolved.created_at) as latest_at
      from resolved group by resolved.stage_key
    ) totals on totals.stage_key = newest.stage_key
    where newest.stage_rn = 1
  ), found as (
    select listed.id, listed.slug, listed.name from listed
    where p_version is null or listed.version = p_version
    order by listed.stage_rn
    limit 1
  ), stage_page as (
    select coalesce(jsonb_agg(jsonb_build_object(
        'slug', left(grouped.slug, 60),
        'name', left(coalesce(grouped.name, grouped.slug), 80),
        'versions', grouped.version_count,
        'latest_version', grouped.version,
        'latest_created_at', grouped.latest_at
      ) order by grouped.rn) filter (where grouped.rn <= 10), '[]'::jsonb) as items,
      coalesce(bool_or(grouped.rn > 10), false) as has_more
    from grouped
  ), version_page as (
    select coalesce(jsonb_agg(jsonb_build_object(
        'version', listed.version,
        'created_at', listed.created_at,
        'decision', internal.bot_artifact_decision(target, listed.id)
      ) order by listed.stage_rn) filter (where listed.stage_rn <= 10), '[]'::jsonb) as items,
      coalesce(bool_or(listed.stage_rn > 10), false) as has_more
    from listed
  )
  select found.id, found.slug, found.name, stage_page.items, stage_page.has_more,
    version_page.items, version_page.has_more
  into chosen_id, chosen_slug, chosen_name, stage_list, stages_more, version_list, versions_more
  from stage_page cross join version_page left join found on true;

  if chosen_id is not null then
    select artifact.* into chosen from public.session_artifacts artifact where artifact.id = chosen_id;
  end if;
  if chosen.id is not null then
    full_body := case jsonb_typeof(chosen.artifact_json)
      when 'string' then chosen.artifact_json #>> '{}'
      else jsonb_pretty(chosen.artifact_json) end;
    body := internal.bot_fit_json_text(full_body, 6500);
  end if;

  return jsonb_build_object(
    'session', internal.bot_session_reference(target),
    'artifact', case when chosen.id is null then null else jsonb_build_object(
      'stage', jsonb_build_object('slug', left(chosen_slug, 60),
        'name', left(coalesce(chosen_name, chosen_slug), 80)),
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
