-- invariant-oracle: allow NoStrandedInProgress -- parks routed jobs by direct writes between cases
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

\ir fixtures/factory_benchmark_frontier.psql
\ir fixtures/stage_routing.psql

-- Benchmark evidence belongs to a stage, not to the slug the stage has today.
-- Fixture evidence: the plan (901) and build (902) stages pass; review (41) has
-- only a stageless failing task and ship (903) has none. Rule 721 routes plan
-- (class 711) and rule 722 routes build (class 712) under a version 2 policy.

create temp table renamed_drafts(label text primary key, id uuid not null);
create function pg_temp.draft(p_label text) returns uuid language sql stable as $$
  select id from renamed_drafts where label = p_label
$$;
create function pg_temp.definition(p_build_slug text, p_version integer default 2) returns jsonb language sql stable as $$
  select revision.definition_json::jsonb || jsonb_build_object('stages', pg_temp.stages(p_build_slug), 'modelRouting',
    jsonb_set(pg_temp.policy(p_version, jsonb_build_array(
        pg_temp.rule(721, 711, 1, case when p_version = 2 then pg_temp.limits(8000, 3, 0.011) else pg_temp.limits(6000, 3, null) end),
        pg_temp.rule(722, 712, 2, case when p_version = 2 then pg_temp.limits(6000, 2, null, 60000)
          else pg_temp.limits(6000, 3, null) end))),
      '{taskClasses,1,slug}', to_jsonb(p_build_slug)))
  from public.factory_definition_revisions revision where revision.id = pg_temp.live_id(43)
$$;
-- The capability check and smoke test that publication requires.
create function pg_temp.saved(p_label text, p_head bigint, p_draft public.factory_definition_drafts) returns uuid
language plpgsql as $$
begin
  insert into public.sandbox_capability_checks(workspace_id, github_repository_id, agent_provider, agent_model,
    sandbox_provider, sandbox_id, sandbox_connection_revision, sandbox_vercel_team_id, sandbox_vercel_project_id, status,
    capabilities, factory_definition_digest)
  select capability.workspace_id, capability.github_repository_id, capability.agent_provider, capability.agent_model,
    capability.sandbox_provider, capability.sandbox_id, capability.sandbox_connection_revision,
    capability.sandbox_vercel_team_id, capability.sandbox_vercel_project_id, capability.status,
    capability.capabilities, p_draft.canonical_digest
  from public.sandbox_capability_checks capability where capability.id = pg_temp.live_id(51);
  insert into public.factory_definition_smoke_tests(workspace_id, factory_id, target_kind, target_id, definition_digest,
    base_activation_number, sandbox_connection_revision, created_by, lease_expires_at, finished_at, status, evidence)
  values (p_draft.workspace_id, p_draft.factory_id, 'draft', p_draft.id, p_draft.canonical_digest, p_head, pg_temp.live_id(50),
    p_draft.created_by, clock_timestamp() + interval '5 minutes', clock_timestamp(), 'passed', '{"runtimeProfile":"vercel"}');
  insert into renamed_drafts values (p_label, p_draft.id);
  return p_draft.id;
end;
$$;
-- A "Draft routing change" for one rule, from the comparison.
create function pg_temp.apply_finding(p_label text, p_head bigint, p_definition jsonb, p_rule integer, p_position integer,
  p_request integer) returns uuid language sql as $$
  select pg_temp.saved(p_label, p_head, draft) from live_scope scope cross join stage_suite suite
  cross join lateral public.save_factory_routing_draft(scope.workspace_id, scope.factory_id, scope.owner_id, p_head,
    p_definition::text, encode(sha256(convert_to(p_definition::text, 'UTF8')), 'hex'), '{"newStageIds":[]}'::jsonb,
    pg_temp.live_id(690), pg_temp.key(p_position), suite.id, (select id from frontier_scorer), pg_temp.live_id(p_rule),
    pg_temp.live_id(p_request), repeat(p_request::text, 16),
    internal.latest_factory_draft_id(scope.workspace_id, scope.factory_id, p_head)) draft;
$$;
-- A save from the definition editor.
create function pg_temp.edit(p_label text, p_head bigint, p_definition jsonb) returns uuid language sql as $$
  select pg_temp.saved(p_label, p_head, draft) from live_scope scope
  cross join lateral public.save_settings_factory_definition_draft(scope.workspace_id, scope.factory_id, scope.owner_id,
    p_head, p_definition::text, encode(sha256(convert_to(p_definition::text, 'UTF8')), 'hex'), '{"newStageIds":[]}'::jsonb,
    internal.latest_factory_draft_id(scope.workspace_id, scope.factory_id, p_head)) draft;
$$;
create function pg_temp.receipts(p_label text) returns text[] language sql stable as $$
  select coalesce(array_agg(case receipt.rule_id when pg_temp.live_id(721) then 'plan'
      when pg_temp.live_id(722) then 'build' end order by receipt.rule_id), '{}')
  from live_scope scope join public.factory_routing_draft_evidence receipt
    on (receipt.workspace_id, receipt.factory_id, receipt.draft_id) = (scope.workspace_id, scope.factory_id,
      internal.factory_routing_draft_receipt_holder(scope.workspace_id, scope.factory_id, pg_temp.draft(p_label)))
$$;
create function pg_temp.activate_reviewed(p_head bigint, p_label text) returns jsonb language sql as $$
  select public.activate_reviewed_factory_routing(scope.workspace_id, scope.factory_id, scope.owner_id, p_head,
    pg_temp.draft(p_label), array['vercel'], array['agentCli']) from live_scope scope
$$;
create function pg_temp.preview(p_head bigint, p_label text, p_slug text) returns text language sql as $$
  select format('%s:%s', receipt#>>'{decision,disposition}', receipt#>>'{decision,reason}') from live_scope scope
  cross join lateral public.preview_factory_model_routing(scope.workspace_id, scope.factory_id, scope.owner_id, p_head,
    pg_temp.draft(p_label), p_slug) receipt
$$;
-- Runs p_sql, rolls it back, and returns 'ok' or the error.
create function pg_temp.probe(p_sql text) returns text language plpgsql as $$
declare outcome text := 'ok';
begin
  begin
    execute p_sql;
    raise exception using errcode = 'P7777', message = 'Roll back the probe.';
  exception when sqlstate 'P7777' then return 'ok';
    when others then return sqlstate || ' ' || sqlerrm;
  end;
end;
$$;

select pg_temp.apply_finding('plan', 0, pg_temp.definition('build'), 721, 1, 3001);
select pg_temp.apply_finding('build', 0, pg_temp.definition('build'), 722, 2, 3002);
select is(pg_temp.receipts('build'), array['plan', 'build'], 'both stages start with their own receipt');
select pg_temp.activate_reviewed(0, 'build');

-- Rename the build stage to assemble, and its class with it. ---------------------------------------------

select pg_temp.edit('renamed', 1, pg_temp.definition('assemble'));
select is(pg_temp.receipts('renamed'), array['plan', 'build'], 'renaming a stage and its task class keeps the receipt');
select is(pg_temp.preview(1, 'renamed', 'assemble'), 'selected:qualified', 'the preview counts the renamed stage''s trials');
select is(pg_temp.probe($$select pg_temp.apply_finding('again', 1, pg_temp.definition('assemble'), 722, 2, 3003)$$), 'ok',
  'the existing comparison still qualifies a draft for the renamed stage');
select is(pg_temp.probe($$select pg_temp.activate_reviewed(1, 'renamed')$$), 'ok', 'the renamed policy activates');

select lives_ok($$select internal.assert_factory_improvement_routing_targets(scope.workspace_id, scope.factory_id,
    pg_temp.definition('assemble'), '[{"kind":"skill_revision"}]') from live_scope scope$$,
  'an improvement candidate is judged on the renamed stage''s trials');
select is(current_setting('wallie.routing_evidence_stages', true), '', 'no definition stays stated after a check');

-- Each definition reads the evidence under its own names: the active revision
-- still calls the stage build while the draft calls it assemble.
select pg_temp.admit('before');
select is((pg_temp.decision('before', 902)).decision->>'disposition', 'selected',
  'a session on the active revision keeps its routing while a draft renames the stage');
select pg_temp.park('before');
select is((select count(*) from public.factory_benchmark_tasks task join stage_tasks stage on stage.task_id = task.id
    where task.source_provenance->>'stageId' = case stage.slot when 3 then pg_temp.live_id(902)
      when 4 then pg_temp.live_id(41) else pg_temp.live_id(901) end::text), 4::bigint,
  'a captured task records the id of its run''s stage');

-- Tasks captured before the stage id was recorded.
savepoint older_tasks;
set local session_replication_role = replica;
update public.factory_benchmark_tasks set source_provenance = source_provenance - 'stageId';
set local session_replication_role = origin;
select is(pg_temp.preview(1, 'renamed', 'assemble'), 'selected:qualified', 'an older task finds its stage through its run');
set local session_replication_role = replica;
update public.agent_runs set stage_id = null where id in (select source_run_id from public.factory_benchmark_tasks);
set local session_replication_role = origin;
select is(array[pg_temp.preview(1, 'renamed', 'plan'), pg_temp.preview(1, 'renamed', 'assemble')],
  array['selected:qualified', 'escalated:evidence_unavailable'],
  'without a known stage id a trial keeps the slug it recorded');
rollback to savepoint older_tasks;

select pg_temp.activate_reviewed(1, 'renamed');
select pg_temp.admit('after');
select is(array[(pg_temp.decision('after', 902)).stage_slug, (pg_temp.decision('after', 902)).decision->>'disposition'],
  array['assemble', 'selected'], 'a new session routes the renamed stage');
select pg_temp.park('after');
savepoint later_activation;
-- A canary compares two activations of the renamed workflow.
select pg_temp.edit('stricter', 2, jsonb_set(pg_temp.definition('assemble'),
  '{modelRouting,rules,0,constraints,qualityFloorBps}', '9000'));
select is(pg_temp.receipts('stricter'), array['build'], 'a later save still retains the renamed stage''s receipt');
select is(pg_temp.probe($$select public.activate_factory_routing_canary(scope.workspace_id, scope.factory_id, scope.owner_id,
    2, pg_temp.draft('stricter'), array['vercel'], array['agentCli'], pg_temp.live_id(712), 5000) from live_scope scope$$),
  'ok', 'the renamed stage can be canaried against its own earlier activation');
select pg_temp.activate_reviewed(2, 'stricter');
-- Restoring needs a current smoke test and capability check for that revision.
insert into public.factory_definition_smoke_tests(workspace_id, factory_id, target_kind, target_id, definition_digest,
  base_activation_number, sandbox_connection_revision, created_by, lease_expires_at, finished_at, status, evidence)
select revision.workspace_id, revision.factory_id, 'revision', revision.id, revision.canonical_digest, 3, pg_temp.live_id(50),
  revision.created_by, clock_timestamp() + interval '5 minutes', clock_timestamp(), 'passed', '{"runtimeProfile":"vercel"}'
from public.factory_definition_revisions revision where revision.source_draft_id = pg_temp.draft('renamed');
select is(pg_temp.probe($$select public.rollback_factory_routing_activation(scope.workspace_id, scope.factory_id,
    scope.owner_id, 3, 2, (select id from public.factory_definition_revisions where source_draft_id = pg_temp.draft('renamed')),
    array['vercel'], array['agentCli']) from live_scope scope$$), 'ok',
  'an earlier activation of the renamed policy can be restored');
rollback to savepoint later_activation;

-- The slug alone does not carry evidence to another stage. -----------------------------------------------

savepoint reused_slug;
create function pg_temp.reused() returns jsonb language sql stable as $$
  select jsonb_set(jsonb_set(pg_temp.definition('assemble'), '{stages,3,slug}', '"build"'),
    '{modelRouting,taskClasses}', '[]'::jsonb || jsonb_build_array(
      jsonb_build_object('id', pg_temp.live_id(711), 'slug', 'plan', 'name', 'Plan work'),
      jsonb_build_object('id', pg_temp.live_id(712), 'slug', 'build', 'name', 'Build work')))
$$;
select pg_temp.edit('back', 2, pg_temp.definition('build'));
select is(pg_temp.receipts('back'), array['plan', 'build'], 'renaming the stage back keeps the receipt');
select pg_temp.edit('reused', 2, pg_temp.reused());
select is(pg_temp.receipts('reused'), array['plan'], 'a class that now names another stage drops the receipt');
select is(pg_temp.preview(2, 'reused', 'build'), 'escalated:evidence_unavailable',
  'a stage that takes over the slug does not inherit the earlier stage''s trials');
rollback to savepoint reused_slug;

-- A stage removed and added again has a new id. Nothing else has its old id, so the slug still decides.
savepoint recreated_stage;
create function pg_temp.recreated(p_slug text) returns jsonb language sql stable as $$
  select jsonb_set(pg_temp.definition(p_slug), '{stages,1,id}', to_jsonb(pg_temp.live_id(909)))
$$;
insert into public.pipeline_stages(id, workspace_id, pipeline_id, position, slug, name, prompt_template_md)
values (pg_temp.live_id(909), pg_temp.live_id(11), pg_temp.live_id(40), 5, 'recreated', 'Recreated', 'Build the task.');
select pg_temp.edit('named', 2, pg_temp.definition('build'));
select pg_temp.edit('recreated', 2, pg_temp.recreated('build'));
select is(array[pg_temp.preview(2, 'recreated', 'build')] || pg_temp.receipts('recreated'),
  array['selected:qualified', 'plan', 'build'], 'a recreated stage with the same slug keeps its evidence');
rollback to savepoint recreated_stage;

-- Version 1 counts the whole comparison and retains receipts by the same rule. -----------------------------

select pg_temp.edit('v1', 2, pg_temp.definition('build', 1));
select pg_temp.apply_finding('v1-build', 2, pg_temp.definition('build', 1), 722, 2, 3004);
select pg_temp.edit('v1-renamed', 2, pg_temp.definition('assemble', 1));
select is(pg_temp.receipts('v1-renamed'), array['build'], 'a version 1 receipt follows the renamed stage');
select pg_temp.edit('v1-stage-only', 2, jsonb_set(pg_temp.definition('assemble', 1), '{stages,1,slug}', '"compile"'));
select is(pg_temp.receipts('v1-stage-only'), array['build'],
  'a version 1 class that names no stage yet keeps its receipt, as before');

select * from finish();
rollback;
