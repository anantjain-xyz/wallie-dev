-- Where Rework and Merging send a session when each factory has its own stages and routing.
-- All fixtures roll back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

create function pg_temp.st_id(slot integer) returns uuid language sql immutable as $$
  select ('82ce0172-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
insert into auth.users(id, email) values (pg_temp.st_id(1), 'stage-target-owner@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.st_id(4), 'stage-targets', 'Stage targets');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.st_id(11), pg_temp.st_id(4), pg_temp.st_id(1), 'human', 'owner');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
values (pg_temp.st_id(30), pg_temp.st_id(4), 82170001, 'https://github.test/installations/82170001', 82170, 'Organization',
  'stage-targets', '{"contents":"write","pull_requests":"write"}');

-- Slugs overlap between factories but never match in full. Published factories route by stage ID, others by slug.
create temp table factory(slot integer primary key, slugs text[], published boolean, id uuid);
insert into factory values (1, '{plan,build,land}', false, null), (2, '{triage,fix,ship}', true, null),
  (3, '{build,plan,review,land}', false, null), (4, '{build,test}', false, null), (5, '{fix,land,build}', true, null);
update factory set id = case when slot = 1
  then (select found.id from public.factories found where found.workspace_id = pg_temp.st_id(4) and found.is_default)
  else (public.create_factory(pg_temp.st_id(4), pg_temp.st_id(1), 'Targets ' || slot, 'targets-' || slot)).id end;
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.st_id(100 + slot), pg_temp.st_id(4), id, 'Targets ' || slot, slot = 1 from factory;
create temp table stage as
select factory.slot, position::integer, slug, pg_temp.st_id(1000 + 10 * factory.slot + position::integer) as id
from factory cross join unnest(slugs) with ordinality item(slug, position);
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md, anyone_can_approve)
select id, pg_temp.st_id(100 + slot), pg_temp.st_id(4), position, slug, initcap(slug), slug, true from stage;
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id, name, full_name, private, html_url, default_branch)
select pg_temp.st_id(200 + slot), pg_temp.st_id(4), id, pg_temp.st_id(30), 821700 + slot, 'targets-' || slot, 'fixture/targets-' || slot,
  true, 'https://github.test/fixture/targets-' || slot, 'main' from factory;
with body as (
  select factory.slot, factory.id, jsonb_build_object('schemaVersion', 1, 'kind', 'serial', 'pipelineId', pg_temp.st_id(100 + slot),
    'repositoryId', pg_temp.st_id(200 + slot), 'sandboxProvider', 'e2b', 'agent', jsonb_build_object('provider', 'codex',
      'model', 'gpt-5.5', 'effort', null, 'concurrencyLimit', 1, 'maxRetries', 1, 'maxTurns', 10, 'stallTimeoutMs', 300000),
    'executionPolicyRevisionId', null, 'deliveryPolicyRevisionId', null, 'operatingRulesMd', '',
    'operatingRuleStageIds', '[]'::jsonb, 'skillIds', '[]'::jsonb, 'toolIds', '[]'::jsonb,
    'stages', (select jsonb_agg(jsonb_build_object('id', stage.id, 'slug', stage.slug, 'name', initcap(stage.slug),
      'description', '', 'promptTemplateMd', stage.slug, 'anyoneCanApprove', true, 'approverMemberIds', '[]'::jsonb,
      'previousStageIds', '[]'::jsonb) order by stage.position) from stage where stage.slot = factory.slot))::text as definition
  from factory where published
), revision as (
  insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json, canonical_digest, created_by)
  select pg_temp.st_id(300 + slot), pg_temp.st_id(4), id, 1, definition, encode(sha256(convert_to(definition, 'UTF8')), 'hex'),
    pg_temp.st_id(1) from body returning id, factory_id
)
insert into public.factory_definition_activations(workspace_id, factory_id, revision_id, activation_number, created_by)
select pg_temp.st_id(4), factory_id, id, 1, pg_temp.st_id(1) from revision;

create function pg_temp.targets() returns jsonb language sql as $$
  select jsonb_object_agg(factory.slot, jsonb_build_array(rework_stage_slug, rework_stage_id, land_stage_slug, land_stage_id))
  from public.factory_linear_stage_routing routing join factory on factory.id = routing.factory_id
$$;
-- Saves one pair of targets, reports 'refused' or the resulting targets of every factory, then undoes it.
create function pg_temp.try_save(p_slot integer, rework text, land text) returns jsonb language plpgsql as $$
declare result jsonb;
begin
  begin
    perform public.save_factory_linear_stage_routing(pg_temp.st_id(4), (select id from factory where slot = p_slot),
      pg_temp.st_id(1), rework, land);
    result := pg_temp.targets();
    raise exception 'undo' using errcode = 'P0777';
  exception when sqlstate 'P0777' then return result; when sqlstate 'PT422' then return '"refused"'; end;
end;
$$;

-- Fix: 82ce0172 (#1213)
select is_empty($$
  select factory.slot, rework, land, saved, expected
  from factory cross join (select distinct slug as rework from stage) reworks
  cross join (select distinct slug as land from stage union select null) lands
  cross join lateral pg_temp.try_save(factory.slot, rework, land) saved
  left join stage rework_stage on (rework_stage.slot, rework_stage.slug) = (factory.slot, rework)
  left join stage land_stage on (land_stage.slot, land_stage.slug) = (factory.slot, land)
  cross join lateral (select case
    when rework_stage.id is null or (land is not null and land_stage.id is null) then '"refused"'::jsonb
    else pg_temp.targets() || jsonb_build_object(factory.slot, jsonb_build_array(rework,
      case when published then rework_stage.id end, land, case when published then land_stage.id end)) end as expected) wanted
  where saved is distinct from expected
$$, 'a factory accepts exactly its own stages as targets, and saving them changes no other factory');

-- One Linear session per factory, sent through one status or a final approval, then undone.
insert into public.sessions(id, workspace_id, factory_id, number, title, creator_member_id, pipeline_id, current_stage_id,
  linear_issue_id, github_repository_id)
select pg_temp.st_id(400 + slot), pg_temp.st_id(4), factory.id, slot, 'Targets ' || slot, pg_temp.st_id(11), pg_temp.st_id(100 + slot),
  stage.id, 'TARGET-' || slot, pg_temp.st_id(200 + slot)
from factory join stage using (slot) where stage.position = 1;
insert into public.session_selected_stages(session_id, workspace_id, stage_id)
select pg_temp.st_id(400 + slot), pg_temp.st_id(4), id from stage on conflict do nothing;
create function pg_temp.send(p_slot integer, rework text, land text, event text) returns text language plpgsql as $$
declare session public.sessions; result text; artifact uuid := gen_random_uuid();
begin
  begin
    -- The first factory is the default one: its targets also stay on the old workspace columns.
    perform public.save_factory_linear_stage_routing(pg_temp.st_id(4), (select id from factory where slot = 1),
      pg_temp.st_id(1), 'plan', case when p_slot % 2 = 0 then 'land' end);
    update public.workspace_linear_routing set rework_stage_slug = 'plan', land_stage_slug = case when p_slot % 2 = 0 then 'land' end
    where workspace_id = pg_temp.st_id(4);
    if rework is null then
      delete from public.factory_linear_stage_routing where factory_id = (select id from factory where slot = p_slot);
    else
      perform public.save_factory_linear_stage_routing(pg_temp.st_id(4), (select id from factory where slot = p_slot),
        pg_temp.st_id(1), rework, land);
    end if;
    if event = 'approve' then
      insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
      select artifact, pg_temp.st_id(4), pg_temp.st_id(400 + p_slot), stage.id, stage.slug, 1, to_jsonb('Artifact'::text)
      from stage where slot = p_slot order by position desc limit 1;
      update public.sessions set current_stage_id = (select id from stage where slot = p_slot order by position desc limit 1)
      where id = pg_temp.st_id(400 + p_slot);
      update public.sessions set phase_status = 'awaiting_review', current_artifact_id = artifact, current_artifact_version = 1
      where id = pg_temp.st_id(400 + p_slot) returning * into session;
      perform public.approve_session_stage(session.id, session.workspace_id, session.current_stage_id, artifact, 1,
        pg_temp.st_id(11), 'codex', 'gpt-5.5', 'project', session.artifact_review_revision);
    else
      select outcome into result from public.sessions target cross join public.workspace_linear_routing config
      cross join lateral public.apply_linear_session_transition(target.id, target.workspace_id, target.linear_issue_id,
        target.updated_at, config.updated_at, 'span', now() + interval '1 minute', 'state', now() + interval '1 minute', event,
        'codex', 'gpt-5.5', 'project') applied
      where target.id = pg_temp.st_id(400 + p_slot) and config.workspace_id = target.workspace_id;
    end if;
    select * into session from public.sessions where id = pg_temp.st_id(400 + p_slot);
    result := case when session.archived_at is not null then 'archived' when event = 'approve' then 'kept open'
      when result = 'routed' then (select slug from stage where id = session.current_stage_id) else result end;
    raise exception 'undo' using errcode = 'P0777';
  exception when sqlstate 'P0777' then return result; end;
end;
$$;
create temp table choice as
select rework_stage.slot, rework_stage.slug as rework, land_stage.slug as land from stage rework_stage
join (select slot, slug from stage union all select slot, null from factory) land_stage on land_stage.slot = rework_stage.slot
where rework_stage.slot > 1
union all select slot, null, null from factory where slot > 1;

-- Fix: 82ce0172 (#1213)
select is_empty($$
  select slot, rework, land, event, outcome, expected
  from choice cross join unnest(array['Rework', 'Merging', 'Done']) event
  cross join lateral pg_temp.send(slot, rework, land, event) outcome
  cross join lateral (select case
    when event = 'Rework' and rework is null then case when 'build' = any(slugs) then 'build' else 'missing_stage' end
    when event = 'Rework' then rework when land is not null then land
    when event = 'Done' then 'archived' else 'observed' end as expected from factory where factory.slot = choice.slot) wanted
  where outcome is distinct from expected
$$, 'Linear Rework, Merging and Done move a session to the targets its own factory chose, or to the defaults');

-- Fix: 82ce0172 (#1213)
select is_empty($$
  select slot, rework, land, outcome from choice cross join lateral pg_temp.send(slot, rework, land, 'approve') outcome
  where outcome is distinct from case when land is null then 'kept open' else 'archived' end
$$, 'final approval archives a Linear session exactly when its own factory has a stage that lands the merge');

-- Saves targets in the default factory and one other, drops stages from the default pipeline, then undoes it.
create function pg_temp.rewrite(kept text[], rework text, land text) returns jsonb language plpgsql as $$
declare result jsonb; saved jsonb;
begin
  begin
    perform public.save_factory_linear_stage_routing(pg_temp.st_id(4), (select id from factory where slot = 1),
      pg_temp.st_id(1), rework, land);
    perform public.save_factory_linear_stage_routing(pg_temp.st_id(4), (select id from factory where slot = 3),
      pg_temp.st_id(1), 'plan', 'land');
    saved := pg_temp.targets();
    result := public.rewrite_default_pipeline(pg_temp.st_id(4), 'Targets 1', (
      select jsonb_agg(jsonb_build_object('id', id, 'slug', slug, 'name', initcap(slug), 'description', '',
        'prompt_template_md', slug, 'approver_member_ids', '[]'::jsonb, 'anyone_can_approve', true) order by position)
      from stage where slot = 1 and slug = any(kept)), null);
    if not (result ->> 'ok')::boolean then raise exception '%', result; end if;
    result := jsonb_build_object('default', pg_temp.targets() -> '1', 'others changed', pg_temp.targets() - '1' <> saved - '1');
    raise exception 'undo' using errcode = 'P0777';
  exception when sqlstate 'P0777' then return result; end;
end;
$$;

-- Fix: 82ce0172 (#1213)
select is_empty($$
  select kept, rework, land, result
  from (values ('{plan}'::text[]), ('{build}'), ('{land}'), ('{plan,build}'), ('{plan,land}'), ('{build,land}'),
    ('{plan,build,land}')) kept_stages(kept)
  cross join unnest('{plan,build,land}'::text[]) rework cross join unnest('{plan,build,land,null}'::text[]) land
  cross join lateral pg_temp.rewrite(kept, rework, land) result
  where result -> 'others changed' <> 'false'
    or not (result #>> '{default,0}') = any(kept) or (rework = any(kept) and result #>> '{default,0}' <> rework)
    or (land is null) <> (result #>> '{default,2}' is null) or not coalesce(result #>> '{default,2}' = any(kept), land is null)
    or (land = any(kept) and result #>> '{default,2}' <> land)
$$, 'dropping default pipeline stages moves only the default factory off them, and only when its target is gone');

select * from finish();
rollback;
