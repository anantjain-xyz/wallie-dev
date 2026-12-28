-- Publishing a definition that renames a routed stage keeps the factory's Linear routes on that
-- stage. All fixtures roll back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

create function pg_temp.id(slot integer) returns uuid language sql immutable as $$
  select ('b1400000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
insert into auth.users(id, email) values (pg_temp.id(1), 'renamed-routes-owner@example.test'),
  (pg_temp.id(2), 'renamed-routes-outsider@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.id(4), 'renamed-routes', 'Renamed routes'),
  (pg_temp.id(5), 'renamed-routes-other', 'Other workspace');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.id(11), pg_temp.id(4), pg_temp.id(1), 'human', 'owner'),
  (pg_temp.id(12), pg_temp.id(5), pg_temp.id(2), 'human', 'owner');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
values (pg_temp.id(30), pg_temp.id(4), 14000001, 'https://github.test/installations/14000001', 1400, 'Organization',
  'renamed-routes', '{"contents":"write","pull_requests":"write"}');

-- A second factory whose linear routing nobody has saved: Rework still points at the label `build`.
create temp table factory as
select (public.create_factory(pg_temp.id(4), pg_temp.id(1), 'Renamed', 'renamed')).id;
insert into public.pipelines(id, workspace_id, factory_id, name) select pg_temp.id(100), pg_temp.id(4), id, 'Renamed' from factory;
-- Stages added in the factory editor exist here only as archived placeholders.
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, archived_at)
select pg_temp.id(1000 + n), pg_temp.id(100), pg_temp.id(4), n, 'factory-stage-' || pg_temp.id(1000 + n), 'Factory stage', now()
from generate_series(1, 4) n;
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id, name, full_name, private, html_url, default_branch)
select pg_temp.id(200), pg_temp.id(4), id, pg_temp.id(30), 1400001, 'renamed', 'fixture/renamed', true,
  'https://github.test/fixture/renamed', 'main' from factory;

create function pg_temp.publish(p_number integer, p_stages jsonb) returns void language sql as $$
  with body as (
    select jsonb_build_object('schemaVersion', 1, 'kind', 'serial', 'pipelineId', pg_temp.id(100),
      'repositoryId', pg_temp.id(200), 'sandboxProvider', 'e2b', 'agent', jsonb_build_object('provider', 'codex',
        'model', 'gpt-5.5', 'effort', null, 'concurrencyLimit', 1, 'maxRetries', 1, 'maxTurns', 10, 'stallTimeoutMs', 300000),
      'executionPolicyRevisionId', null, 'deliveryPolicyRevisionId', null, 'operatingRulesMd', '',
      'operatingRuleStageIds', '[]'::jsonb, 'skillIds', '[]'::jsonb, 'toolIds', '[]'::jsonb,
      'stages', (select jsonb_agg(jsonb_build_object('id', pg_temp.id(1000 + (stage->>0)::integer), 'slug', stage->>1,
        'name', stage->>1, 'description', '', 'promptTemplateMd', 'Work.', 'anyoneCanApprove', true,
        'approverMemberIds', '[]'::jsonb, 'previousStageIds', '[]'::jsonb) order by position)
        from jsonb_array_elements(p_stages) with ordinality item(stage, position)))::text as definition
  ), revision as (
    insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json, canonical_digest, created_by)
    select pg_temp.id(300 + p_number), pg_temp.id(4), factory.id, 1, definition, encode(sha256(convert_to(definition, 'UTF8')), 'hex'),
      pg_temp.id(1) from body cross join factory returning id, factory_id
  )
  insert into public.factory_definition_activations(workspace_id, factory_id, revision_id, activation_number, created_by)
  select pg_temp.id(4), factory_id, id, p_number, pg_temp.id(1) from revision;
$$;
create function pg_temp.start_session(p_slot integer, p_revision integer) returns void language sql as $$
  insert into public.sessions(id, workspace_id, factory_id, number, title, creator_member_id, pipeline_id, current_stage_id,
    linear_issue_id, github_repository_id, factory_definition_revision_id, execute_pinned_definition, factory_definition_provenance)
  select pg_temp.id(400 + p_slot), pg_temp.id(4), factory.id, p_slot, 'Renamed ' || p_slot, pg_temp.id(11), pg_temp.id(100),
    pg_temp.id(1001), 'RENAMED-' || p_slot, pg_temp.id(200), pg_temp.id(300 + p_revision), true, 'pinned' from factory;
  insert into public.session_selected_stages(session_id, workspace_id, stage_id)
  select pg_temp.id(400 + p_slot), pg_temp.id(4), (stage->>'id')::uuid
  from public.factory_definition_revisions revision
  cross join jsonb_array_elements(revision.definition_json::jsonb->'stages') stage
  where revision.id = pg_temp.id(300 + p_revision) on conflict do nothing;
$$;
create function pg_temp.move(p_slot integer, p_span integer, p_state text, p_status text) returns text language sql as $$
  select applied.outcome from public.sessions session
  join public.workspace_linear_routing config on config.workspace_id = session.workspace_id
  cross join lateral public.apply_linear_session_transition(session.id, session.workspace_id, session.linear_issue_id,
    session.updated_at, config.updated_at, 'span-' || p_span, now() + p_span * interval '1 minute', p_state,
    now() + p_span * interval '1 minute', p_status, 'codex', 'gpt-5.5', 'project') applied
  where session.id = pg_temp.id(400 + p_slot)
$$;
create function pg_temp.route() returns text language sql as $$
  select concat_ws(' ', rework_stage_slug, right(rework_stage_id::text, 4), '/', land_stage_slug, right(land_stage_id::text, 4))
  from public.factory_linear_stage_routing routing join factory on factory.id = routing.factory_id
$$;
create function pg_temp.reset_route(p_rework text, p_land text) returns void language sql as $$
  update public.factory_linear_stage_routing routing
  set rework_stage_slug = p_rework, land_stage_slug = p_land, rework_stage_id = null, land_stage_id = null
  from factory where factory.id = routing.factory_id
$$;
create function pg_temp.stage_of(p_slot integer) returns uuid language sql as $$
  select current_stage_id from public.sessions where id = pg_temp.id(400 + p_slot)
$$;

select is(pg_temp.route(), 'build /', 'a new factory reworks at the label build');
select pg_temp.publish(1, '[[1,"plan"],[2,"build"]]');
select is(pg_temp.route(), 'build /', 'a definition that keeps the label leaves the route alone');
select pg_temp.start_session(1, 1);
select is(pg_temp.move(1, 1, 'state-rework', 'Rework'), 'routed', 'Rework finds the build stage by its label');

select pg_temp.publish(2, '[[1,"plan"],[2,"implement"]]');
select pg_temp.start_session(2, 2);
select is(pg_temp.route(), 'implement 1002 /', 'a published rename records which stage the route means');
select is(pg_temp.move(2, 1, 'state-rework', 'Rework'), 'routed',
  'Rework still finds the build stage after a published rename that nobody saved routing for');
select is(pg_temp.stage_of(2), pg_temp.id(1002), 'the session restarts at the renamed stage');
select is(pg_temp.move(1, 1, 'state-rework', 'Rework'), 'duplicate',
  'recording the stage does not repeat a Rework that already ran');
select is(pg_temp.move(1, 2, 'state-rework', 'Rework'), 'routed', 'a session of the earlier definition reworks too');
select is(pg_temp.stage_of(1), pg_temp.id(1002), 'both labels name the same stage');

-- Another stage takes the old label in the same publication.
select pg_temp.reset_route('implement', 'plan');
select pg_temp.publish(3, '[[1,"ship"],[2,"code"],[3,"implement"],[4,"plan"]]');
select is(pg_temp.route(), 'code 1002 / ship 1001', 'both routes follow their stages when new stages take the labels');
select pg_temp.start_session(3, 3);
select is(pg_temp.move(3, 1, 'state-rework', 'Rework') || ' ' || pg_temp.stage_of(3), 'routed ' || pg_temp.id(1002),
  'Rework reaches the renamed stage, not the stage that took its label');
select is(pg_temp.move(3, 2, 'state-done', 'Done') || ' ' || pg_temp.stage_of(3), 'routed ' || pg_temp.id(1001),
  'Done reaches the renamed landing stage');

-- A route with an ID already follows its stage; one that names no stage cannot be guessed.
select pg_temp.publish(4, '[[1,"release"],[2,"make"]]');
select is(pg_temp.route(), 'code 1002 / ship 1001', 'a recorded stage is not recorded again');
select pg_temp.reset_route('build', 'land');
select pg_temp.publish(5, '[[1,"alpha"],[2,"beta"]]');
select is(pg_temp.route(), 'build / land', 'a label that named no stage in the previous definition stays as it was');
select pg_temp.start_session(5, 5);
select is(pg_temp.move(5, 1, 'state-rework', 'Rework'), 'missing_stage', 'such a route is reported, not redirected');
select pg_temp.publish(6, '[[1,"alpha"]]');
select pg_temp.reset_route('alpha', null);
select pg_temp.publish(7, '[[2,"beta"]]');
select is(pg_temp.route(), 'alpha /', 'a removed stage is not replaced by another one');

select is((select array_agg(distinct rework_stage_slug || coalesce(rework_stage_id::text, '')) from public.factory_linear_stage_routing
  where factory_id <> (select id from factory) and workspace_id in (pg_temp.id(4), pg_temp.id(5))), array['build'],
  'other factories keep their routes');

-- Linear statuses the reconciler has seen.
select is(array(select role || ' ' || privilege from unnest(array['anon', 'authenticated', 'service_role']) role,
    unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) privilege
  where has_table_privilege(role, 'public.linear_observed_statuses', privilege) order by 1),
  array['service_role delete', 'service_role insert', 'service_role select', 'service_role update'],
  'only the server reads and writes the observed Linear statuses');

select * from finish();
rollback;
