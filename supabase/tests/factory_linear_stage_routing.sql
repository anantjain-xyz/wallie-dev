-- Linear stage routing is stored, validated and resolved per factory.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

-- Seed: workspace W (acme-corp), owner U1 / member mem1 (manager of the default
-- factory), member U2 / mem2 (plain member of the default factory only).
create temp table ids as select
  'b1b2c3d4-0001-4000-8000-000000000001'::uuid as workspace_id,
  'e1b2c3d4-0001-4000-8000-000000000001'::uuid as default_factory_id,
  'd1b2c3d4-0001-4000-8000-000000000001'::uuid as default_pipeline_id,
  'a1b2c3d4-0001-4000-8000-000000000001'::uuid as owner_user_id,
  'a1b2c3d4-0002-4000-8000-000000000002'::uuid as member_user_id,
  'c1b2c3d4-0001-4000-8000-000000000001'::uuid as owner_member_id;
grant select on ids to authenticated;

-- Seed contains fixed session numbers beyond the allocation counter.
insert into internal.workspace_issue_counters as counters(workspace_id,last_issue_number)
select ids.workspace_id, coalesce(max(session.number), 0)
from ids left join public.sessions session on session.workspace_id = ids.workspace_id
group by ids.workspace_id
on conflict(workspace_id) do update set last_issue_number=greatest(counters.last_issue_number,excluded.last_issue_number);

-- ---------------------------------------------------------------- shape

select ok((select relrowsecurity from pg_class where oid = 'public.factory_linear_stage_routing'::regclass),
  'factory stage routing has row level security');
select ok(has_table_privilege('authenticated', 'public.factory_linear_stage_routing', 'SELECT')
  and not has_table_privilege('authenticated', 'public.factory_linear_stage_routing', 'INSERT')
  and not has_table_privilege('authenticated', 'public.factory_linear_stage_routing', 'UPDATE')
  and not has_table_privilege('authenticated', 'public.factory_linear_stage_routing', 'DELETE')
  and not has_table_privilege('anon', 'public.factory_linear_stage_routing', 'SELECT'),
  'members can only read factory stage routing');
select ok(has_function_privilege('service_role',
    'public.save_factory_linear_stage_routing(uuid,uuid,uuid,text,text,boolean,uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated',
    'public.save_factory_linear_stage_routing(uuid,uuid,uuid,text,text,boolean,uuid)', 'EXECUTE')
  and not has_function_privilege('anon',
    'public.save_factory_linear_stage_routing(uuid,uuid,uuid,text,text,boolean,uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated',
    'public.read_factory_linear_stage_routing(uuid,uuid,uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated',
    'public.save_linear_status_mappings(uuid,uuid,jsonb)', 'EXECUTE'),
  'routing commands are service-role only');
select is((select count(*) from pg_proc
  where pronamespace = 'public'::regnamespace and proname = 'save_linear_routing_config'),
  0::bigint, 'the retired combined routing save no longer exists');
select is((select count(*) from public.factories factory
  where not exists (select 1 from public.factory_linear_stage_routing routing
    where (routing.workspace_id, routing.factory_id) = (factory.workspace_id, factory.id))),
  0::bigint, 'every factory has a stage routing row');

-- ------------------------------------------------------ second factory

create temp table factory_b as
select factory.id from ids
cross join lateral public.create_factory(ids.workspace_id, ids.owner_user_id, 'Routing B', 'routing-b') factory;
grant select on factory_b to authenticated;

select ok((select rework_stage_slug = 'build' and land_stage_slug is null
    and rework_stage_id is null and land_stage_id is null
  from public.factory_linear_stage_routing where factory_id = (select id from factory_b)),
  'a new factory is seeded with rework at build and manual merge');

-- Factory B publishes its own definition: triage → fix → ship.
create temp table b as select
  '7a110000-0001-4000-8000-000000000001'::uuid as pipeline_id,
  '7a110000-0002-4000-8000-000000000001'::uuid as triage_id,
  '7a110000-0002-4000-8000-000000000002'::uuid as fix_id,
  '7a110000-0002-4000-8000-000000000003'::uuid as ship_id,
  '7a110000-0003-4000-8000-000000000001'::uuid as repository_id,
  '7a110000-0004-4000-8000-000000000001'::uuid as revision_id,
  null::text as digest;
insert into public.pipelines(id, workspace_id, factory_id, name)
select b.pipeline_id, ids.workspace_id, factory_b.id, 'Routing B pipeline' from b, ids, factory_b;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
select stage.id, b.pipeline_id, ids.workspace_id, stage.position, stage.slug, initcap(stage.slug), stage.slug
from b cross join ids
cross join lateral (values (b.triage_id, 1, 'triage'), (b.fix_id, 2, 'fix'), (b.ship_id, 3, 'ship'))
  stage(id, position, slug);
insert into public.github_repositories (id, workspace_id, factory_id, github_installation_id, repo_id,
  name, full_name, html_url, default_branch, private)
select b.repository_id, ids.workspace_id, factory_b.id, installation.id,
  (select coalesce(max(repo_id), 0) + 1 from public.github_repositories where github_installation_id = installation.id),
  'routing-b', 'example/routing-b', 'https://example.test/routing-b', 'main', true
from b, ids, factory_b
join public.github_installations installation on true
where installation.workspace_id = (select workspace_id from ids);
insert into public.user_codex_credentials (user_id, credential_type, encrypted_credential)
select owner_user_id, 'platform_api_key', 'synthetic-local-ciphertext' from ids
on conflict (user_id) do nothing;
with bundle as (
  select jsonb_build_object(
    'schemaVersion', 1, 'kind', 'serial', 'pipelineId', b.pipeline_id, 'repositoryId', b.repository_id,
    'sandboxProvider', 'e2b', 'agent', jsonb_build_object('provider', 'codex', 'model', 'gpt-5.5',
      'effort', null, 'concurrencyLimit', 1, 'maxRetries', 1, 'maxTurns', 10, 'stallTimeoutMs', 300000),
    'executionPolicyRevisionId', null, 'deliveryPolicyRevisionId', null, 'operatingRulesMd', '',
    'operatingRuleStageIds', '[]'::jsonb, 'skillIds', '[]'::jsonb, 'toolIds', '[]'::jsonb,
    'stages', (select jsonb_agg(jsonb_build_object('id', stage.id, 'slug', stage.slug, 'name', stage.name,
      'description', '', 'promptTemplateMd', stage.slug, 'anyoneCanApprove', true,
      'approverMemberIds', '[]'::jsonb, 'previousStageIds', '[]'::jsonb) order by stage.position)
      from public.pipeline_stages stage where stage.pipeline_id = b.pipeline_id)
  )::text as definition
  from b
), stored as (
  insert into public.factory_definition_revisions
    (id, workspace_id, factory_id, schema_version, definition_json, canonical_digest, created_by)
  select b.revision_id, ids.workspace_id, factory_b.id, 1, bundle.definition,
    encode(sha256(convert_to(bundle.definition, 'UTF8')), 'hex'), ids.owner_user_id
  from bundle, b, ids, factory_b returning canonical_digest
)
update b set digest = stored.canonical_digest from stored;
insert into public.factory_definition_activations
  (workspace_id, factory_id, revision_id, activation_number, created_by)
select ids.workspace_id, factory_b.id, b.revision_id, 1, ids.owner_user_id from ids, factory_b, b;

select ok((select options->'stages' @> '[{"slug": "triage"}, {"slug": "fix"}, {"slug": "ship"}]'::jsonb
    and jsonb_array_length(options->'stages') = 3
    and options->>'revisionId' = (select revision_id::text from b)
  from ids cross join factory_b
  cross join lateral internal.factory_linear_stage_route_options(ids.workspace_id, factory_b.id) options),
  'a published factory offers its own active revision stages');

-- --------------------------------------------------------- validation

create function pg_temp.save_b(actor uuid, rework text, land text) returns public.factory_linear_stage_routing
language sql as $$
  select public.save_factory_linear_stage_routing(ids.workspace_id, factory_b.id, actor, rework, land)
  from ids cross join factory_b
$$;
create function pg_temp.save_default(actor uuid, rework text, land text) returns public.factory_linear_stage_routing
language sql as $$
  select public.save_factory_linear_stage_routing(ids.workspace_id, ids.default_factory_id, actor, rework, land)
  from ids
$$;

-- Make the routing version observable inside this transaction.
set local session_replication_role = replica;
update public.workspace_linear_routing set updated_at = '2000-01-01T00:00:00Z'
where workspace_id = (select workspace_id from ids);
set local session_replication_role = origin;

select ok((select rework_stage_slug = 'fix' and land_stage_slug = 'ship'
    and rework_stage_id = (select fix_id from b) and land_stage_id = (select ship_id from b)
  from pg_temp.save_b((select owner_user_id from ids), 'fix', 'ship')),
  'a manager saves targets from the factory''s own published stages, with their stable IDs');
select ok((select updated_at > '2000-01-01T00:00:00Z' from public.workspace_linear_routing
  where workspace_id = (select workspace_id from ids)),
  'saving a factory''s stage routing advances the workspace routing version');
select throws_ok($$select pg_temp.save_b((select owner_user_id from ids), 'build', null)$$,
  'PT422', null, 'a stage of another factory is not a valid target');
select throws_ok($$select pg_temp.save_default((select owner_user_id from ids), 'fix', null)$$,
  'PT422', null, 'the default factory rejects a stage that only exists in another factory');
select throws_ok($$select pg_temp.save_b((select member_user_id from ids), 'fix', null)$$,
  '42501', null, 'a member without a manager grant cannot save another factory''s routing');
select throws_ok($$select pg_temp.save_default((select member_user_id from ids), 'build', null)$$,
  '42501', null, 'a factory member who is not a manager cannot save routing');
select throws_ok($$select public.save_factory_linear_stage_routing(ids.workspace_id, factory_b.id,
    ids.owner_user_id, 'fix', null, true, gen_random_uuid()) from ids cross join factory_b$$,
  'PT409', null, 'a stale published revision is refused');
select ok((select (public.save_factory_linear_stage_routing(ids.workspace_id, factory_b.id,
    ids.owner_user_id, 'fix', 'ship', true, b.revision_id)).rework_stage_slug = 'fix' from ids, factory_b, b),
  'the displayed published revision is accepted');
select ok((select land_stage_slug = 'land' and rework_stage_slug = 'build'
  from public.factory_linear_stage_routing where factory_id = (select default_factory_id from ids)),
  'saving one factory leaves the default factory''s routing unchanged');

-- ---------------------------------------------------------------- reads

select ok((select (result->>'canManage')::boolean
    and result->'routing'->>'reworkStageSlug' = 'fix' and result->'routing'->>'landStageSlug' = 'ship'
    and jsonb_array_length(result->'stages') = 3 and result->>'revisionId' = (select revision_id::text from b)
  from ids cross join factory_b
  cross join lateral public.read_factory_linear_stage_routing(ids.workspace_id, factory_b.id, ids.owner_user_id) result),
  'the read returns the factory''s routing, stage options and manager status');
select ok((select not (result->>'canManage')::boolean
  from ids cross join lateral public.read_factory_linear_stage_routing(
    ids.workspace_id, ids.default_factory_id, ids.member_user_id) result),
  'a factory member reads routing without manage access');
select throws_ok($$select public.read_factory_linear_stage_routing(ids.workspace_id, factory_b.id,
    ids.member_user_id) from ids cross join factory_b$$,
  'P0002', null, 'a member without access to the factory cannot read its routing');
select throws_ok($$select public.read_factory_linear_stage_routing(ids.workspace_id, factory_b.id,
    gen_random_uuid()) from ids cross join factory_b$$,
  '42501', null, 'a non-member cannot read routing');

-- ------------------------------------------------------------------ RLS

set local role authenticated;
set local "request.jwt.claim.role" = 'authenticated';
set local "request.jwt.claim.sub" = 'a1b2c3d4-0002-4000-8000-000000000002';
select is((select array_agg(factory_id) from public.factory_linear_stage_routing
  where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'),
  array['e1b2c3d4-0001-4000-8000-000000000001'::uuid],
  'a member sees only the routing of factories they can access');
select throws_ok($$update public.factory_linear_stage_routing set rework_stage_slug = 'plan'$$,
  '42501', null, 'members cannot write factory stage routing directly');
set local "request.jwt.claim.sub" = 'a1b2c3d4-0001-4000-8000-000000000001';
select is((select count(*) from public.factory_linear_stage_routing
  where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'),
  2::bigint, 'a workspace owner sees every factory''s routing');
reset role;
set local "request.jwt.claim.role" = 'service_role';

-- ---------------------------------------------------- transition reader

-- Each factory routes Rework to its own target: the default factory to
-- `build`, factory B to `fix` (B's pipeline has no `build` stage).
create temp table session_b as select admitted.* from ids, factory_b, b
cross join lateral public.create_session_command_once(ids.workspace_id, ids.owner_member_id,
  gen_random_uuid(), repeat('c', 64), b.digest, 'Routing B proof', 'Route per factory', 'codex', 'gpt-5.5',
  '{}'::uuid[], session_github_repository_id => b.repository_id,
  selected_stage_ids => array[b.triage_id, b.fix_id, b.ship_id], target_factory_id => factory_b.id) admitted;
-- Nondefault factories admit prompt sessions only; link the issue afterwards.
update public.sessions set linear_issue_id = 'ROUTE-B' where id = (select session_id from session_b);
create temp table session_a as select * from public.create_session_with_first_job(
  'b1b2c3d4-0001-4000-8000-000000000001', 'c1b2c3d4-0001-4000-8000-000000000001',
  'Routing A proof', 'Route per factory', 'codex', 'gpt-5.5', 'ROUTE-A', null, null,
  'd1b2c3d4-0001-4000-8000-000000000001');
select ok((select factory_id = (select id from factory_b) from public.sessions
  where id = (select session_id from session_b)), 'the B session belongs to factory B');

create function pg_temp.route(target_session uuid, issue text, status text, span integer default 1)
returns table(outcome text, job_ids uuid[], run_ids uuid[], job_id uuid, run_id uuid) language sql as $$
  select * from public.apply_linear_session_transition(target_session,
    'b1b2c3d4-0001-4000-8000-000000000001', issue,
    (select updated_at from public.sessions where id = target_session),
    (select updated_at from public.workspace_linear_routing
      where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'),
    'span-' || issue || '-' || span, now() + span * interval '1 second', 'state-' || status,
    now() + span * interval '1 second',
    status, 'codex', 'gpt-5.5', 'project');
$$;

create temp table route_b as select * from pg_temp.route((select session_id from session_b), 'ROUTE-B', 'Rework');
select is((select outcome from route_b), 'routed', 'Rework routes a factory B session');
select is((select run.stage_slug from public.agent_runs run join route_b on route_b.run_id = run.id),
  'fix', 'factory B Rework uses factory B''s rework stage');
create temp table route_a as select * from pg_temp.route((select session_id from session_a), 'ROUTE-A', 'Rework');
select is((select run.stage_slug from public.agent_runs run join route_a on route_a.run_id = run.id),
  'build', 'default factory Rework uses the default factory''s rework stage');

-- A factory without a routing row behaves like the defaults instead of failing.
delete from public.factory_linear_stage_routing where factory_id = (select id from factory_b);
select is((select outcome from pg_temp.route((select session_id from session_b), 'ROUTE-B', 'Merging', 2)),
  'observed', 'a factory with no routing row pauses at Merging (manual merge)');

-- ------------------------------------------------------------- backfill

-- The migration copies each workspace's targets to its default factory only.
delete from public.factory_linear_stage_routing where workspace_id = (select workspace_id from ids);
update public.workspace_linear_routing set rework_stage_slug = 'review', land_stage_slug = 'land',
  rework_stage_id = null, land_stage_id = null
where workspace_id = (select workspace_id from ids);
select ok(internal.backfill_factory_linear_stage_routing() >= 2, 'the backfill inserts missing factory rows');
select ok((select rework_stage_slug = 'review' and land_stage_slug = 'land'
  from public.factory_linear_stage_routing where factory_id = (select default_factory_id from ids)),
  'the backfill copies the workspace targets to the default factory');
select ok((select rework_stage_slug = 'build' and land_stage_slug is null
  from public.factory_linear_stage_routing where factory_id = (select id from factory_b)),
  'the backfill starts other factories from the defaults');
select is(internal.backfill_factory_linear_stage_routing(), 0, 'the backfill is idempotent');

select * from finish();
rollback;
