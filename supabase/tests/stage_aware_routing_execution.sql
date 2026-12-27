-- invariant-oracle: allow NoStrandedInProgress, SuccessJobHasSuccessRun -- completes and cancels routed jobs by direct writes between cases
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';
set local request.jwt.claim.sub = '59000000-0000-4000-8000-000000000001';

select public.set_git_continuity_release(true, revision, 'Stage-aware routing execution fixture')
from public.get_git_continuity_release_state() where not enabled;

create function pg_temp.rid(slot integer) returns uuid language sql immutable as $$
  select ('59000000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;

-- Fixture --------------------------------------------------------------------------
--
-- Stages A (plan, 21), B (build, 22) and C (ship, 23). The pinned definition
-- carries a routing policy and stage runtimes on A and B, so a routed A is
-- also checked against its own stage runtime. Sessions are admitted on a plain
-- definition; the routed definition, the stage decisions and the scopes are
-- fixture rows written as the table owner, as nothing writes stage scope yet.

insert into auth.users(id, email) values (pg_temp.rid(1), 'stage-aware-routing-owner@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.rid(10), 'stage-aware-routing', 'Stage-aware routing');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.rid(11), pg_temp.rid(10), pg_temp.rid(1), 'human', 'owner');
insert into public.pipelines(id, workspace_id, name, is_default) values (pg_temp.rid(20), pg_temp.rid(10), 'Pipeline', true);
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name) values
  (pg_temp.rid(21), pg_temp.rid(20), pg_temp.rid(10), 1, 'plan', 'Plan'),
  (pg_temp.rid(22), pg_temp.rid(20), pg_temp.rid(10), 2, 'build', 'Build'),
  (pg_temp.rid(23), pg_temp.rid(20), pg_temp.rid(10), 3, 'ship', 'Ship');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type,
  target_name, permissions) values
  (pg_temp.rid(30), pg_temp.rid(10), 59000001, 'https://github.com/settings/installations/59000001', 5900,
   'Organization', 'fixture', '{"contents":"write","pull_requests":"write"}');
insert into public.github_repositories(id, workspace_id, github_installation_id, repo_id, name, full_name, private,
  html_url, default_branch) values
  (pg_temp.rid(31), pg_temp.rid(10), pg_temp.rid(30), 59000011, 'stage-aware-routing', 'fixture/stage-aware-routing',
   true, 'https://github.com/fixture/stage-aware-routing', 'main');
insert into public.user_codex_credentials(user_id, credential_type, encrypted_credential) values
  (pg_temp.rid(1), 'platform_api_key', 'stage-aware-routing-ciphertext');
insert into public.workspace_sandbox_settings(workspace_id, active_provider) values (pg_temp.rid(10), 'e2b')
  on conflict (workspace_id) do update set active_provider = excluded.active_provider;
insert into public.workspace_e2b_sandbox_connections(workspace_id, encrypted_api_key)
  values (pg_temp.rid(10), 'stage-aware-routing-sandbox-ciphertext');

create temp table fixture_scope as
select f.workspace_id, f.id as factory_id from public.factories f where f.workspace_id = pg_temp.rid(10) and f.is_default;
create function pg_temp.factory() returns uuid language sql stable as $$ select factory_id from fixture_scope $$;
create temp table fixture_agent as
select jsonb_build_object('agentId', agent.id, 'promptRevisionId', revision.id, 'promptMd', revision.prompt_md,
  'promptSha256', revision.prompt_sha256) as body
from public.factory_agents agent join fixture_scope scope using (workspace_id, factory_id)
join public.factory_agent_prompt_revisions revision on revision.agent_id = agent.id and revision.revision_number = 1
where agent.is_default;

create function pg_temp.stage(p_slot integer, p_slug text, p_override jsonb default null) returns jsonb
language sql immutable as $$
  select jsonb_build_object('id', pg_temp.rid(p_slot), 'slug', p_slug, 'name', initcap(p_slug), 'description', '',
    'promptTemplateMd', initcap(p_slug) || ' {{session.title}}.', 'anyoneCanApprove', true,
    'previousStageIds', '[]'::jsonb, 'approverMemberIds', '[]'::jsonb)
    || case when p_override is null then '{}'::jsonb else jsonb_build_object('agent', p_override) end
$$;
create function pg_temp.definition(p_overrides boolean default false, p_extra jsonb default '{}'::jsonb) returns jsonb
language sql immutable as $$
  select jsonb_build_object(
    'schemaVersion', 1, 'kind', 'serial', 'sandboxProvider', 'e2b',
    'pipelineId', pg_temp.rid(20), 'repositoryId', pg_temp.rid(31),
    'executionPolicyRevisionId', null, 'deliveryPolicyRevisionId', null,
    'skillIds', '[]'::jsonb, 'toolIds', '[]'::jsonb, 'operatingRulesMd', '', 'operatingRuleStageIds', '[]'::jsonb,
    'agent', jsonb_build_object('provider', 'codex', 'model', 'gpt-5.5', 'effort', 'high',
      'concurrencyLimit', 1, 'stallTimeoutMs', 900000, 'maxRetries', 3, 'maxTurns', 5),
    'stages', jsonb_build_array(
      pg_temp.stage(21, 'plan', case when p_overrides then
        '{"provider":"codex","model":"gpt-5.5-plan-stage","effort":null}'::jsonb end),
      pg_temp.stage(22, 'build', case when p_overrides then
        '{"provider":"codex","model":"gpt-5.5-mini","effort":"medium"}'::jsonb end),
      pg_temp.stage(23, 'ship'))) || p_extra
$$;
create function pg_temp.digest(p_definition jsonb) returns text language sql immutable as $$
  select encode(sha256(convert_to(p_definition::text, 'UTF8')), 'hex')
$$;
create function pg_temp.add_revision(p_slot integer, p_definition jsonb) returns void language sql as $$
  insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json,
    canonical_digest, created_by)
  select pg_temp.rid(p_slot), workspace_id, factory_id, 1, p_definition::text, pg_temp.digest(p_definition), pg_temp.rid(1)
  from fixture_scope
$$;

select pg_temp.add_revision(600, pg_temp.definition());
insert into public.factory_definition_activations(workspace_id, factory_id, revision_id, activation_number, created_by)
select workspace_id, factory_id, pg_temp.rid(600), 1, pg_temp.rid(1) from fixture_scope;
insert into public.sandbox_capability_checks(workspace_id, github_repository_id, status, capabilities,
  sandbox_provider, agent_provider, agent_model, sandbox_connection_revision, factory_definition_digest, checked_at)
select c.workspace_id, pg_temp.rid(31), 'success',
  (select jsonb_object_agg(probe, jsonb_build_object('ok', true, 'detail', null))
    from unnest(array['git','node','packageManager','agentCli','playwrightPackage','chromium','screenshotSmoke']) probe),
  'e2b', 'codex', 'gpt-5.5', c.connection_revision, pg_temp.digest(pg_temp.definition()), clock_timestamp()
from public.workspace_e2b_sandbox_connections c where c.workspace_id = pg_temp.rid(10);

create function pg_temp.admit(p_title text) returns uuid language sql as $$
  select created.session_id from public.create_session_with_first_job(
    pg_temp.rid(10), pg_temp.rid(11), p_title, 'Stage-aware routing fixture', 'codex', 'gpt-5.5',
    session_github_repository_id => pg_temp.rid(31)) created
$$;
create temp table fixture_sessions(label text primary key, id uuid not null);
insert into fixture_sessions values
  ('stage', pg_temp.admit('Stage-scoped, plan routed')),
  ('stage-b', pg_temp.admit('Stage-scoped, build routed')),
  ('stage-at-b', pg_temp.admit('Stage-scoped, attempt at build')),
  ('stage-at-c', pg_temp.admit('Stage-scoped, attempt at ship')),
  ('routed', pg_temp.admit('Session-scoped routed')),
  ('plain', pg_temp.admit('Session-scoped unrouted'));
create function pg_temp.sid(p_label text) returns uuid language sql stable as $$
  select id from fixture_sessions where label = p_label
$$;

-- The routed target revision and the pinned definition with a policy.
select pg_temp.add_revision(601, pg_temp.definition() || jsonb_build_object('implementationAgent', body))
from fixture_agent;
select pg_temp.add_revision(602, pg_temp.definition(true, jsonb_build_object(
  'modelRouting', '{"version":1,"taskClasses":[],"rules":[],"onUnmatched":{"kind":"escalate"}}'::jsonb,
  'implementationAgent', body))) from fixture_agent;

create function pg_temp.execution(p_model text, p_key text) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'configuration', jsonb_build_object('agentId', agent.body->'agentId', 'definitionRevisionId', pg_temp.rid(601),
      'harness', 'codex', 'modelKey', 'openai/' || p_model, 'workerRuntime', 'workerd'),
    'modelName', p_model, 'effort', 'low', 'sandboxProvider', 'e2b',
    'sandboxConnectionRevision', connection.connection_revision,
    'definitionDigest', revision.canonical_digest, 'implementationAgent', agent.body - 'promptMd',
    'benchmarkCandidateKey', p_key)
  from fixture_agent agent cross join public.factory_definition_revisions revision
  cross join public.workspace_e2b_sandbox_connections connection
  where revision.id = pg_temp.rid(601) and connection.workspace_id = pg_temp.rid(10)
$$;
create function pg_temp.decision(p_execution jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('version', 1, 'mode', 'active', 'disposition', 'selected',
    'configuration', p_execution->'configuration', 'benchmarkCandidateKey', p_execution->'benchmarkCandidateKey')
$$;

-- Pin every fixture session to the routed definition and write its scope.
set constraints all immediate;
alter table public.sessions disable trigger preserve_session_factory_definition_pin;
update public.sessions set factory_definition_revision_id = pg_temp.rid(602)
where id in (select id from fixture_sessions);
alter table public.sessions enable trigger preserve_session_factory_definition_pin;
alter table public.session_factory_admission_inputs disable trigger user;
update public.session_factory_admission_inputs
set definition_revision_id = pg_temp.rid(602), definition_digest = (select canonical_digest
    from public.factory_definition_revisions where id = pg_temp.rid(602)),
  routing_scope = case when session_id in (pg_temp.sid('routed'), pg_temp.sid('plain')) then 'session' else 'stage' end,
  routing_decision = case when session_id = pg_temp.sid('routed')
    then pg_temp.decision(pg_temp.execution('gpt-5.5-routed', 'session-key')) end,
  routing_execution = case when session_id = pg_temp.sid('routed')
    then pg_temp.execution('gpt-5.5-routed', 'session-key') end
where session_id in (select id from fixture_sessions);
alter table public.session_factory_admission_inputs enable trigger user;
insert into public.session_factory_stage_routing_decisions(session_id, stage_id, workspace_id, factory_id,
  activation_number, stage_position, stage_slug, decision, execution)
select pg_temp.sid('stage'), pg_temp.rid(21), workspace_id, factory_id, 1, 1, 'plan',
  pg_temp.decision(pg_temp.execution('gpt-5.5-plan', 'plan-key')), pg_temp.execution('gpt-5.5-plan', 'plan-key')
from fixture_scope
union all
select label.id, pg_temp.rid(21), workspace_id, factory_id, 1, 1, 'plan',
  pg_temp.decision(pg_temp.execution('gpt-5.5-plan', 'plan-key')), pg_temp.execution('gpt-5.5-plan', 'plan-key')
from fixture_scope cross join fixture_sessions label where label.label in ('stage-at-b', 'stage-at-c')
union all
select pg_temp.sid('stage-b'), pg_temp.rid(22), workspace_id, factory_id, 1, 2, 'build',
  pg_temp.decision(pg_temp.execution('gpt-5.5-build', 'build-key')), pg_temp.execution('gpt-5.5-build', 'build-key')
from fixture_scope;
set constraints all deferred;

-- The admission's first jobs were stamped under the plain definition.
-- Requeue each session's first stage under its routed pin.
update public.agent_runs set status = 'canceled', finished_at = clock_timestamp()
where session_id in (select id from fixture_sessions);
update public.agent_jobs set status = 'canceled' where session_id in (select id from fixture_sessions);

create function pg_temp.runtime(p_label text, p_stage integer) returns jsonb language sql stable as $$
  select internal.session_stage_runtime(s, pg_temp.rid(p_stage)) from public.sessions s where s.id = pg_temp.sid(p_label)
$$;
select is(array[pg_temp.runtime('stage', 21)->>'source', pg_temp.runtime('stage', 22)->>'source',
    pg_temp.runtime('stage', 23)->>'source'], array['routing', 'stage', 'definition'],
  'the stage-scoped fixture has a routed, a stage-runtime and a definition stage');
select is(array[pg_temp.runtime('routed', 21)->>'source', pg_temp.runtime('plain', 22)->>'source'],
  array['routing', 'stage'], 'the session-scoped fixtures are routed and unrouted');

create function pg_temp.enqueue(p_label text, p_stage integer) returns table(job_id uuid, run_id uuid)
language sql as $$
  select queued.job_id, queued.run_id from public.enqueue_session_job_with_run(pg_temp.sid(p_label), pg_temp.rid(10),
    pg_temp.rid(p_stage), pg_temp.rid(11), 'manual_run', 'cursor', 'ignored-by-pinned-definition', 'code') queued
$$;
create function pg_temp.run_runtime(p_run uuid) returns text language sql stable as $$
  select format('%s/%s', model_provider, model_name) from public.agent_runs where id = p_run
$$;
create function pg_temp.finish_job(p_job uuid) returns void language sql as $$
  update public.agent_runs set status = 'canceled', finished_at = clock_timestamp()
  where agent_job_id = p_job and status in ('queued', 'started', 'running');
  update public.agent_jobs set status = 'canceled' where id = p_job and status in ('queued', 'started', 'running');
$$;

-- Enqueue -------------------------------------------------------------------------------

create temp table plan_queue as select * from pg_temp.enqueue('stage', 21);
select is(pg_temp.run_runtime(run_id), 'codex/gpt-5.5-plan',
  'enqueue stamps a routed stage with its routing, ahead of its stage runtime') from plan_queue;
select is((select format('%s/%s', agent_id, agent_prompt_revision_id) from public.agent_runs where id = q.run_id),
  (select format('%s/%s', body->>'agentId', body->>'promptRevisionId') from fixture_agent),
  'the queued routed run pins the routed implementation agent') from plan_queue q;

-- Claim -----------------------------------------------------------------------------------

create function pg_temp.claim(p_runtime text) returns uuid language sql as $$
  select claimed.id from public.claim_next_agent_job(false, 5, p_runtime) claimed
$$;
select is(pg_temp.claim('node'), null::uuid, 'a worker on another runtime cannot claim the routed stage''s job');
select is(pg_temp.claim('workerd'), (select job_id from plan_queue),
  'a worker on the routed stage''s runtime claims its job');
select is((select claimed_worker_runtime from public.agent_jobs where id = (select job_id from plan_queue)), 'workerd',
  'the claim records the worker runtime');

-- Attempt start, run pinning and manifest linkage ------------------------------------------

create function pg_temp.start(p_job uuid, p_provider text, p_model text) returns uuid language plpgsql as $$
declare owner public.sessions;
begin
  select s.* into strict owner from public.sessions s join public.agent_jobs j on j.session_id = s.id where j.id = p_job;
  return public.start_session_job_attempt(p_job, 1, owner.current_stage_id, owner.current_artifact_version,
    p_provider, p_model, 'code', 'wallie/stage-aware-' || p_job::text);
end;
$$;
create function pg_temp.pin_manifest(p_job uuid, p_run uuid, p_effort text) returns boolean language plpgsql as $$
begin
  perform public.pin_session_job_git_input(p_job, 1, p_run, pg_temp.rid(31), 'main', repeat('a', 40));
  update public.agent_runs run set sandbox_provider = 'e2b', sandbox_connection_revision = connection.connection_revision,
    sandbox_id = 'sbx_stage_aware'
  from public.workspace_e2b_sandbox_connections connection
  where run.id = p_run and connection.workspace_id = pg_temp.rid(10);
  return public.pin_session_attempt_manifest(p_job, p_run, 1, repeat('b', 64), 24, 3, repeat('a', 40), '[]',
    'workerd', 7, p_effort, pg_temp.rid(11));
end;
$$;
create function pg_temp.manifest_link(p_run uuid) returns text language sql stable as $$
  select format('%s/%s', routing_decision_session_id, routing_decision_stage_id)
  from public.session_attempt_manifests where run_id = p_run
$$;

select throws_ok(format('select pg_temp.start(%L, %L, %L)', job_id, 'codex', 'gpt-5.5-plan-stage'), '23514',
  'The claimed attempt does not match the pinned routing configuration.',
  'a routed stage rejects its own stage runtime') from plan_queue;
select throws_ok(format('select pg_temp.start(%L, %L, %L)', job_id, 'codex', 'gpt-5.5'), '23514',
  'The claimed attempt does not match the pinned routing configuration.',
  'a routed stage rejects the definition agent') from plan_queue;
update public.agent_jobs set claimed_worker_runtime = 'node' where id = (select job_id from plan_queue);
select throws_ok(format('select pg_temp.start(%L, %L, %L)', job_id, 'codex', 'gpt-5.5-plan'), '23514',
  'The claimed attempt does not match the pinned routing configuration.',
  'a routed stage rejects a worker on another runtime') from plan_queue;
update public.agent_jobs set claimed_worker_runtime = 'workerd' where id = (select job_id from plan_queue);
create temp table plan_attempt as select job_id, pg_temp.start(job_id, 'codex', 'gpt-5.5-plan') as run_id from plan_queue;
select is(run_id, (select run_id from plan_queue), 'the routed stage starts on its routed runtime') from plan_attempt;
select is(pg_temp.run_runtime(run_id), 'codex/gpt-5.5-plan', 'the started run keeps the routed runtime') from plan_attempt;
select throws_ok(format('update public.agent_runs set model_name = %L where id = %L', 'gpt-5.5-plan-stage', run_id),
  '23514', 'Run model must match the pinned routing configuration.',
  'the run pin enforces the routing of the run''s stage') from plan_attempt;
select throws_ok(format('select pg_temp.pin_manifest(%L, %L, %L)', job_id, run_id, 'high'), '23514',
  'The attempt manifest does not match the pinned routing configuration.',
  'the manifest of a routed stage is checked against that stage''s routing') from plan_attempt;
select ok(pg_temp.pin_manifest(job_id, run_id, 'low'), 'the routed stage pins its manifest') from plan_attempt;
select is(pg_temp.manifest_link(run_id), format('%s/%s', pg_temp.sid('stage'), pg_temp.rid(21)),
  'the manifest links the routed stage''s decision') from plan_attempt;

-- Approval and rejection --------------------------------------------------------------------

create function pg_temp.publish(p_label text) returns void language plpgsql as $$
declare owner public.sessions; artifact uuid;
begin
  select * into strict owner from public.sessions where id = pg_temp.sid(p_label);
  -- Review without a Git root: these assertions cover only the queued runtime.
  alter table public.session_git_roots disable trigger user;
  delete from public.session_git_roots where session_id = owner.id;
  alter table public.session_git_roots enable trigger user;
  update public.agent_runs set status = 'success', finished_at = clock_timestamp()
  where session_id = owner.id and status in ('queued', 'started', 'running');
  update public.agent_jobs set status = 'success' where session_id = owner.id and status in ('queued', 'started', 'running');
  insert into public.session_artifacts(workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
  select owner.workspace_id, owner.id, owner.current_stage_id, stage.slug, owner.current_artifact_version + 1,
    to_jsonb('Reviewed fixture'::text)
  from public.pipeline_stages stage where stage.id = owner.current_stage_id
  returning id into artifact;
  update public.sessions set phase_status = 'awaiting_review', current_artifact_version = owner.current_artifact_version + 1,
    current_artifact_id = artifact where id = owner.id;
end;
$$;
create function pg_temp.approve(p_label text) returns uuid language sql as $$
  select approved.run_id from public.sessions s cross join lateral public.approve_session_stage(s.id, s.workspace_id,
    s.current_stage_id, s.current_artifact_id, s.current_artifact_version, pg_temp.rid(11), 'cursor',
    'ignored-by-pinned-definition', 'code', s.artifact_review_revision) approved
  where s.id = pg_temp.sid(p_label)
$$;
create function pg_temp.reject(p_label text) returns uuid language sql as $$
  select rejected.run_id from public.sessions s cross join lateral public.reject_session_stage(s.id, s.workspace_id,
    s.current_artifact_version, 'Try again', 'cursor', 'ignored-by-pinned-definition', s.current_stage_id,
    s.current_artifact_id, 'code', pg_temp.rid(11)) rejected
  where s.id = pg_temp.sid(p_label)
$$;
create function pg_temp.queued_job(p_run uuid) returns uuid language sql stable as $$
  select agent_job_id from public.agent_runs where id = p_run
$$;

select pg_temp.publish('stage');
create temp table plan_rejected as select pg_temp.reject('stage') as run_id;
select is(pg_temp.run_runtime(run_id), 'codex/gpt-5.5-plan', 'rejecting a routed stage re-runs it on its routing')
from plan_rejected;
select pg_temp.finish_job(pg_temp.queued_job(run_id)) from plan_rejected;
select pg_temp.publish('stage');
create temp table build_queue as select null::uuid as job_id, pg_temp.approve('stage') as run_id;
update build_queue set job_id = pg_temp.queued_job(run_id);
select is(pg_temp.run_runtime(run_id), 'codex/gpt-5.5-mini',
  'approving the routed stage enqueues the next stage on its stage runtime') from build_queue;

select is(pg_temp.claim('node'), (select job_id from build_queue),
  'an unrouted stage of a stage-scoped session is claimed by any worker runtime');

select pg_temp.publish('stage');
create temp table build_rejected as select pg_temp.reject('stage') as run_id;
select is(pg_temp.run_runtime(run_id), 'codex/gpt-5.5-mini', 'rejecting an unrouted stage re-runs it on its stage runtime')
from build_rejected;
select pg_temp.finish_job(pg_temp.queued_job(run_id)) from build_rejected;
select pg_temp.publish('stage');
create temp table ship_queue as select null::uuid as job_id, pg_temp.approve('stage') as run_id;
update ship_queue set job_id = pg_temp.queued_job(run_id);
select is(pg_temp.run_runtime(run_id), 'codex/gpt-5.5',
  'approving into a stage without a runtime enqueues the definition agent') from ship_queue;
select is(pg_temp.claim('node'), (select job_id from ship_queue), 'a definition-agent stage is claimed by any worker runtime');
select pg_temp.finish_job(job_id) from ship_queue;

-- A routed later stage beats its stage runtime, and its routing does not leak
-- into the next stage.
select pg_temp.publish('stage-b');
create temp table routed_build_queue as select null::uuid as job_id, pg_temp.approve('stage-b') as run_id;
update routed_build_queue set job_id = pg_temp.queued_job(run_id);
select is(pg_temp.run_runtime(run_id), 'codex/gpt-5.5-build',
  'approving into a routed stage enqueues its routing ahead of its stage runtime') from routed_build_queue;
select is(pg_temp.claim('node'), null::uuid, 'a routed later stage is not claimed by another worker runtime');
select is(pg_temp.claim('workerd'), (select job_id from routed_build_queue),
  'a routed later stage is claimed by its routed worker runtime');
select pg_temp.publish('stage-b');
create temp table routed_build_rejected as select pg_temp.reject('stage-b') as run_id;
select is(pg_temp.run_runtime(run_id), 'codex/gpt-5.5-build', 'rejecting a routed later stage re-runs it on its routing')
from routed_build_rejected;
select pg_temp.finish_job(pg_temp.queued_job(run_id)) from routed_build_rejected;
select pg_temp.publish('stage-b');
create temp table after_routed_queue as select null::uuid as job_id, pg_temp.approve('stage-b') as run_id;
update after_routed_queue set job_id = pg_temp.queued_job(run_id);
select is(pg_temp.run_runtime(run_id), 'codex/gpt-5.5',
  'approving a routed stage into an unrouted stage enqueues the definition agent, not the reviewed stage''s routing')
from after_routed_queue;
select pg_temp.finish_job(job_id) from after_routed_queue;

-- Attempts on later stages. These sessions start directly at their stage.
create function pg_temp.move_and_enqueue(p_label text, p_stage integer) returns table(job_id uuid, run_id uuid)
language plpgsql as $$
begin
  update public.sessions set current_stage_id = pg_temp.rid(p_stage) where id = pg_temp.sid(p_label);
  return query select * from pg_temp.enqueue(p_label, p_stage);
end;
$$;

create temp table build_queue_direct as select * from pg_temp.move_and_enqueue('stage-at-b', 22);
select is(pg_temp.claim('node'), (select job_id from build_queue_direct),
  'an unrouted stage with a stage runtime is claimed by any worker runtime');
select throws_ok(format('select pg_temp.start(%L, %L, %L)', job_id, 'codex', 'gpt-5.5-plan'), '23514',
  'This worker cannot run the stage''s pinned runtime.',
  'an unrouted stage with a stage runtime rejects another stage''s routing') from build_queue_direct;
select throws_ok(format('select pg_temp.start(%L, %L, %L)', job_id, 'codex', 'gpt-5.5'), '23514',
  'This worker cannot run the stage''s pinned runtime.',
  'an unrouted stage with a stage runtime rejects the definition agent') from build_queue_direct;
create temp table build_attempt as select job_id, pg_temp.start(job_id, 'codex', 'gpt-5.5-mini') as run_id
from build_queue_direct;
select is(run_id, (select run_id from build_queue_direct), 'an unrouted stage starts on its stage runtime')
from build_attempt;
select ok(pg_temp.pin_manifest(job_id, run_id, 'medium'), 'an unrouted stage pins its manifest') from build_attempt;
select is(pg_temp.manifest_link(run_id), '/', 'an unrouted stage''s manifest links no routing decision')
from build_attempt;
select pg_temp.finish_job(job_id) from build_attempt;

create temp table ship_queue_direct as select * from pg_temp.move_and_enqueue('stage-at-c', 23);
select is(pg_temp.claim('node'), (select job_id from ship_queue_direct),
  'a definition-agent stage is claimed by any worker runtime');
create temp table ship_attempt as select job_id, pg_temp.start(job_id, 'codex', 'gpt-5.5') as run_id
from ship_queue_direct;
select is(run_id, (select run_id from ship_queue_direct), 'a definition-agent stage starts on the definition agent')
from ship_attempt;
select ok(pg_temp.pin_manifest(job_id, run_id, 'high'), 'a definition-agent stage pins its manifest') from ship_attempt;
select pg_temp.finish_job(job_id) from ship_attempt;

-- Session-scope parity --------------------------------------------------------------------------
--
-- Session-scoped sessions keep exactly the previous results and errors. Every
-- expectation below also holds for the function bodies before this change.

create temp table routed_queue as select * from pg_temp.enqueue('routed', 21);
select is(pg_temp.run_runtime(run_id), 'codex/gpt-5.5-routed', 'session scope: enqueue stamps the session routing')
from routed_queue;
select is(pg_temp.claim('node'), null::uuid, 'session scope: another worker runtime cannot claim a routed job');
select is(pg_temp.claim('workerd'), (select job_id from routed_queue), 'session scope: the routed worker runtime claims');
select throws_ok(format('select pg_temp.start(%L, %L, %L)', job_id, 'codex', 'gpt-5.5-plan-stage'), '23514',
  'The claimed attempt does not match the pinned routing configuration.',
  'session scope: a routed attempt rejects another model') from routed_queue;
update public.agent_jobs set claimed_worker_runtime = 'node' where id = (select job_id from routed_queue);
select throws_ok(format('select pg_temp.start(%L, %L, %L)', job_id, 'codex', 'gpt-5.5-routed'), '23514',
  'The claimed attempt does not match the pinned routing configuration.',
  'session scope: a routed attempt rejects another worker runtime') from routed_queue;
update public.agent_jobs set claimed_worker_runtime = 'workerd' where id = (select job_id from routed_queue);
create temp table routed_attempt as select job_id, pg_temp.start(job_id, 'codex', 'gpt-5.5-routed') as run_id
from routed_queue;
select is(run_id, (select run_id from routed_queue), 'session scope: a routed attempt starts on the routing')
from routed_attempt;
select throws_ok(format('update public.agent_runs set model_name = %L where id = %L', 'gpt-5.5', run_id),
  '23514', 'Run model must match the pinned routing configuration.', 'session scope: the run pin keeps the routing')
from routed_attempt;
select throws_ok(format('select pg_temp.pin_manifest(%L, %L, %L)', job_id, run_id, 'high'), '23514',
  'The attempt manifest does not match the pinned routing configuration.',
  'session scope: a manifest is checked against the session routing') from routed_attempt;
select ok(pg_temp.pin_manifest(job_id, run_id, 'low'), 'session scope: a routed manifest pins') from routed_attempt;
select is(pg_temp.manifest_link(run_id), format('%s/', pg_temp.sid('routed')),
  'session scope: the manifest links the admission decision without a stage') from routed_attempt;
select pg_temp.publish('routed');
create temp table routed_rejected as select pg_temp.reject('routed') as run_id;
select is(pg_temp.run_runtime(run_id), 'codex/gpt-5.5-routed', 'session scope: rejection re-runs on the routing')
from routed_rejected;
select pg_temp.finish_job(pg_temp.queued_job(run_id)) from routed_rejected;
select pg_temp.publish('routed');
create temp table routed_next as select pg_temp.approve('routed') as run_id;
select is(pg_temp.run_runtime(run_id), 'codex/gpt-5.5-routed', 'session scope: approval keeps the session routing')
from routed_next;
select pg_temp.finish_job(pg_temp.queued_job(run_id)) from routed_next;

create temp table plain_queue as select * from pg_temp.enqueue('plain', 21);
select is(pg_temp.run_runtime(run_id), 'codex/gpt-5.5-plan-stage', 'session scope: an unrouted enqueue stamps the stage runtime')
from plain_queue;
select is(pg_temp.claim('node'), (select job_id from plain_queue), 'session scope: any worker runtime claims an unrouted job');
select throws_ok(format('select pg_temp.start(%L, %L, %L)', job_id, 'codex', 'gpt-5.5'), '23514',
  'This worker cannot run the stage''s pinned runtime.',
  'session scope: an unrouted attempt rejects the definition agent for a stage runtime') from plain_queue;
create temp table plain_attempt as select job_id, pg_temp.start(job_id, 'codex', 'gpt-5.5-plan-stage') as run_id
from plain_queue;
select is(run_id, (select run_id from plain_queue), 'session scope: an unrouted attempt starts on the stage runtime')
from plain_attempt;
select ok(pg_temp.pin_manifest(job_id, run_id, 'high'), 'session scope: an unrouted manifest pins') from plain_attempt;
select is(pg_temp.manifest_link(run_id), '/', 'session scope: an unrouted manifest links nothing') from plain_attempt;
select pg_temp.publish('plain');
create temp table plain_rejected as select pg_temp.reject('plain') as run_id;
select is(pg_temp.run_runtime(run_id), 'codex/gpt-5.5-plan-stage', 'session scope: rejection re-runs on the stage runtime')
from plain_rejected;
select pg_temp.finish_job(pg_temp.queued_job(run_id)) from plain_rejected;
select pg_temp.publish('plain');
create temp table plain_build as select pg_temp.approve('plain') as run_id;
select is(pg_temp.run_runtime(run_id), 'codex/gpt-5.5-mini', 'session scope: approval stamps the next stage runtime')
from plain_build;
select pg_temp.finish_job(pg_temp.queued_job(run_id)) from plain_build;
select pg_temp.publish('plain');
create temp table plain_ship as select pg_temp.approve('plain') as run_id;
select is(pg_temp.run_runtime(run_id), 'codex/gpt-5.5', 'session scope: approval stamps the definition agent')
from plain_ship;
select pg_temp.finish_job(pg_temp.queued_job(run_id)) from plain_ship;

-- Workflow join and repository validation attempts start on the routing of
-- the stage they run. They need the workflow fixtures, so those tests live in
-- stage_routing_workflow_join.sql and stage_routing_workflow_repository.sql.

-- Credential and MCP resolution --------------------------------------------------------------
--
-- A service-backed definition with a provider credential and one bearer MCP
-- server. Routing keeps the harness and agent (as the pinned overlay requires)
-- and changes the model.

insert into auth.users(id, email) values (pg_temp.rid(2), 'stage-aware-routing-member@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.rid(200), 'stage-aware-routing-service', 'Service routing');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.rid(201), pg_temp.rid(200), pg_temp.rid(1), 'human', 'owner'),
  (pg_temp.rid(202), pg_temp.rid(200), pg_temp.rid(2), 'human', 'member');
insert into public.pipelines(id, workspace_id, name, is_default) values (pg_temp.rid(210), pg_temp.rid(200), 'Pipeline', true);
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name) values
  (pg_temp.rid(211), pg_temp.rid(210), pg_temp.rid(200), 1, 'service-build', 'Build');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type,
  target_name, permissions) values
  (pg_temp.rid(220), pg_temp.rid(200), 59000201, 'https://github.com/settings/installations/59000201', 5902,
   'Organization', 'fixture', '{"contents":"write","pull_requests":"write"}');
insert into public.github_repositories(id, workspace_id, github_installation_id, repo_id, name, full_name, private,
  html_url, default_branch) values
  (pg_temp.rid(221), pg_temp.rid(200), pg_temp.rid(220), 59000221, 'service-writer', 'fixture/service-writer', true,
   'https://github.com/fixture/service-writer', 'main');
insert into public.execution_policy_revisions(id, workspace_id, revision, requirements, created_by) values
  (pg_temp.rid(230), pg_temp.rid(200), 1,
   '{"version":1,"maxRepairAttempts":2,"maxExecutionMs":300000,"maxTotalTokens":10000,"maxCostUsd":5}', pg_temp.rid(1));
insert into public.workspace_sandbox_settings(workspace_id, active_provider) values (pg_temp.rid(200), 'e2b')
  on conflict (workspace_id) do update set active_provider = excluded.active_provider;
insert into public.workspace_e2b_sandbox_connections(workspace_id, encrypted_api_key)
  values (pg_temp.rid(200), 'stage-aware-routing-service-sandbox');
insert into public.workspace_secrets(id, workspace_id, key, encrypted_value, value_preview) values
  (pg_temp.rid(240), pg_temp.rid(200), 'STAGE_ROUTING_MCP_BEARER', 'synthetic-mcp-material', '...fixture'),
  (pg_temp.rid(241), pg_temp.rid(200), 'STAGE_ROUTING_PROVIDER_KEY', 'synthetic-provider-material', '...provider');

create temp table principal as
select principal.* from public.factories factory
cross join lateral public.create_service_principal(factory.workspace_id, factory.id, pg_temp.rid(1),
  'Fixture service', 'stage-aware-routing-service') principal
where factory.workspace_id = pg_temp.rid(200) and factory.is_default;
create temp table service_agent as
select agent.id, revision.id as revision_id, revision.prompt_md, revision.prompt_sha256
from public.factory_agents agent join principal using (workspace_id, factory_id)
join public.factory_agent_prompt_revisions revision on revision.agent_id = agent.id and revision.revision_number = 1
where agent.is_default;
create temp table mcp_revision as
select created.* from principal cross join lateral public.create_factory_mcp_server(principal.workspace_id,
  principal.factory_id, pg_temp.rid(1), 'Fixture MCP', 'fixture-mcp', 'https://fixture.example.test/mcp',
  array['search'], 'bearer') created;
create temp table service_grant as
select approved.* from principal cross join mcp_revision
cross join lateral public.approve_factory_execution_grant(principal.workspace_id, principal.factory_id, pg_temp.rid(1),
  principal.id, pg_temp.rid(221), '{}'::uuid[], array[mcp_revision.id::text || '/search'], pg_temp.rid(230),
  pg_temp.rid(201), clock_timestamp() + interval '10 minutes', 0) approved;
create temp table provider_binding as
select binding.* from service_grant cross join service_agent agent
cross join lateral public.create_factory_secret_binding(service_grant.workspace_id, service_grant.factory_id,
  pg_temp.rid(1), service_grant.id, service_grant.version, agent.id, 'codex', pg_temp.rid(241)) binding;
create temp table bearer_binding as
select binding.* from service_grant cross join service_agent agent cross join mcp_revision
cross join lateral public.create_factory_mcp_secret_binding(service_grant.workspace_id, service_grant.factory_id,
  pg_temp.rid(1), service_grant.id, service_grant.version, agent.id, mcp_revision.id, pg_temp.rid(240)) binding;

create function pg_temp.service_definition(p_extra jsonb default '{}'::jsonb) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'schemaVersion', 1, 'kind', 'serial', 'pipelineId', pg_temp.rid(210), 'repositoryId', pg_temp.rid(221),
    'readContextRepositoryIds', '[]'::jsonb, 'toolIds', jsonb_build_array(mcp.id::text || '/search'),
    'executionPolicyRevisionId', pg_temp.rid(230),
    'executionGrant', jsonb_build_object('id', service_grant.id, 'version', service_grant.version),
    'credentialBindingId', provider_binding.id,
    'implementationAgent', jsonb_build_object('agentId', agent.id, 'promptRevisionId', agent.revision_id,
      'promptMd', agent.prompt_md, 'promptSha256', agent.prompt_sha256),
    'sandboxProvider', 'e2b', 'agent', jsonb_build_object('provider', 'codex', 'model', 'gpt-5.5'),
    'stages', jsonb_build_array(jsonb_build_object('id', pg_temp.rid(211), 'slug', 'service-build', 'name', 'Build')),
    'mcpManifest', jsonb_build_object('agentId', agent.id, 'servers', jsonb_build_array(jsonb_build_object(
      'toolRevisionId', mcp.id, 'serverId', mcp.server_id, 'serverSlug', 'fixture-mcp',
      'revisionNumber', mcp.revision_number, 'endpoint', mcp.endpoint, 'operations', jsonb_build_array('search'),
      'auth', jsonb_build_object('kind', 'bearer', 'secretBindingId', bearer.id)))))
    || p_extra
  from service_grant cross join service_agent agent cross join mcp_revision mcp cross join bearer_binding bearer
  cross join provider_binding
$$;
create function pg_temp.service_revision(p_slot integer, p_definition jsonb) returns void language sql as $$
  insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json,
    canonical_digest, created_by)
  select pg_temp.rid(p_slot), workspace_id, factory_id, 1, p_definition::text, pg_temp.digest(p_definition), pg_temp.rid(1)
  from principal
$$;
select pg_temp.service_revision(250, pg_temp.service_definition());
insert into public.factory_definition_activations(workspace_id, factory_id, revision_id, activation_number, created_by)
select workspace_id, factory_id, pg_temp.rid(250), 1, pg_temp.rid(1) from principal;
select pg_temp.service_revision(251, pg_temp.service_definition('{"agent":{"provider":"codex","model":"gpt-5.5-target"}}'));
select pg_temp.service_revision(252, pg_temp.service_definition(
  '{"modelRouting":{"version":1,"taskClasses":[],"rules":[],"onUnmatched":{"kind":"escalate"}}}'));

create function pg_temp.service_execution(p_model text) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'configuration', jsonb_build_object('agentId', agent.id, 'definitionRevisionId', pg_temp.rid(251),
      'harness', 'codex', 'modelKey', 'openai/' || p_model, 'workerRuntime', 'workerd'),
    'modelName', p_model, 'effort', 'low', 'sandboxProvider', 'e2b',
    'sandboxConnectionRevision', connection.connection_revision, 'credentialBindingId', provider_binding.id,
    'definitionDigest', revision.canonical_digest,
    'implementationAgent', jsonb_build_object('agentId', agent.id, 'promptRevisionId', agent.revision_id,
      'promptSha256', agent.prompt_sha256),
    'benchmarkCandidateKey', p_model || '-key')
  from service_agent agent cross join provider_binding cross join public.factory_definition_revisions revision
  cross join public.workspace_e2b_sandbox_connections connection
  where revision.id = pg_temp.rid(251) and connection.workspace_id = pg_temp.rid(200)
$$;

create function pg_temp.admit_service(p_title text) returns uuid language sql as $$
  select created.session_id from public.create_session_with_first_job(pg_temp.rid(200), pg_temp.rid(202), p_title,
    'Service routing fixture', 'codex', 'gpt-5.5', session_github_repository_id => pg_temp.rid(221)) created
$$;
insert into fixture_sessions values
  ('service-stage', pg_temp.admit_service('Service stage-scoped routed')),
  ('service-routed', pg_temp.admit_service('Service session-scoped routed')),
  ('service-override', pg_temp.admit_service('Service session-scoped overridden')),
  ('service-plain', pg_temp.admit_service('Service unrouted'));
update public.agent_runs set status = 'canceled', finished_at = clock_timestamp()
where session_id in (select id from fixture_sessions where label like 'service-%');
update public.agent_jobs set status = 'canceled'
where session_id in (select id from fixture_sessions where label like 'service-%');

set constraints all immediate;
alter table public.sessions disable trigger preserve_session_factory_definition_pin;
update public.sessions set factory_definition_revision_id = pg_temp.rid(252)
where id in (pg_temp.sid('service-stage'), pg_temp.sid('service-routed'), pg_temp.sid('service-override'));
alter table public.sessions enable trigger preserve_session_factory_definition_pin;
alter table public.session_factory_admission_inputs disable trigger user;
update public.session_factory_admission_inputs
set definition_revision_id = pg_temp.rid(252), definition_digest = (select canonical_digest
    from public.factory_definition_revisions where id = pg_temp.rid(252)),
  routing_scope = case when session_id = pg_temp.sid('service-stage') then 'stage' else 'session' end,
  routing_decision = case when session_id in (pg_temp.sid('service-routed'), pg_temp.sid('service-override'))
    then pg_temp.decision(pg_temp.service_execution('gpt-5.5-routed')) end,
  routing_execution = case when session_id in (pg_temp.sid('service-routed'), pg_temp.sid('service-override'))
    then pg_temp.service_execution('gpt-5.5-routed') end
where session_id in (pg_temp.sid('service-stage'), pg_temp.sid('service-routed'), pg_temp.sid('service-override'));
alter table public.session_factory_admission_inputs enable trigger user;
insert into public.session_factory_stage_routing_decisions(session_id, stage_id, workspace_id, factory_id,
  activation_number, stage_position, stage_slug, decision, execution)
select pg_temp.sid('service-stage'), pg_temp.rid(211), workspace_id, factory_id, 1, 1, 'service-build',
  pg_temp.decision(pg_temp.service_execution('gpt-5.5-build')), pg_temp.service_execution('gpt-5.5-build')
from principal;
set constraints all deferred;

create function pg_temp.service_attempt(p_label text, p_model text) returns table(job_id uuid, run_id uuid)
language plpgsql as $$
declare queued record; owner public.sessions; started uuid;
begin
  select * into strict queued from public.enqueue_session_job_with_run(pg_temp.sid(p_label), pg_temp.rid(200),
    pg_temp.rid(211), null, 'manual_run', 'codex', 'ignored-by-pinned-definition', 'code');
  select * into strict owner from public.sessions where id = pg_temp.sid(p_label);
  update public.agent_jobs set git_continuity_release_revision = (select revision from public.get_git_continuity_release_state()),
    status = 'running', attempt_count = 1, claimed_worker_runtime = 'workerd' where id = queued.job_id;
  started := public.start_session_job_attempt(queued.job_id, 1, owner.current_stage_id, owner.current_artifact_version,
    'codex', p_model, 'code', 'wallie/stage-aware-service-' || queued.job_id::text);
  perform public.pin_session_job_git_input(queued.job_id, 1, started, pg_temp.rid(221), 'main', repeat('a', 40));
  update public.agent_runs run set sandbox_provider = 'e2b', sandbox_connection_revision = connection.connection_revision,
    sandbox_id = 'sbx_stage_aware_service'
  from public.workspace_e2b_sandbox_connections connection
  where run.id = started and connection.workspace_id = pg_temp.rid(200);
  if not public.pin_session_attempt_manifest(queued.job_id, started, 1, repeat('b', 64), 24, 3, repeat('a', 40), '[]',
      'workerd', 7, 'low', null) then
    raise exception 'The service fixture could not pin its attempt.';
  end if;
  return query select queued.job_id, started;
end;
$$;
create function pg_temp.credential(p_job uuid, p_run uuid) returns text language sql as $$
  select format('%s/%s', resolved.agent_provider, resolved.encrypted_value)
  from public.resolve_factory_run_credential(pg_temp.rid(200), p_job, p_run, 1) resolved
$$;
create function pg_temp.mcp_material(p_job uuid, p_run uuid) returns text language sql as $$
  select string_agg(resolved.encrypted_value, ',')
  from public.resolve_factory_run_mcp_credentials(pg_temp.rid(200), p_job, p_run, 1) resolved
$$;

create temp table service_stage_attempt as select * from pg_temp.service_attempt('service-stage', 'gpt-5.5-build');
select is(pg_temp.run_runtime(run_id), 'codex/gpt-5.5-build', 'a routed service stage runs on its routing')
from service_stage_attempt;
select is(pg_temp.manifest_link(run_id), format('%s/%s', pg_temp.sid('service-stage'), pg_temp.rid(211)),
  'the routed service stage links its stage decision') from service_stage_attempt;
select is(pg_temp.credential(job_id, run_id), 'codex/synthetic-provider-material',
  'a routed stage resolves its provider credential on the stage''s routed model') from service_stage_attempt;
select is(pg_temp.mcp_material(job_id, run_id), 'synthetic-mcp-material',
  'a routed stage resolves its MCP credentials on the stage''s routed model') from service_stage_attempt;
select throws_ok(format('update public.agent_runs set model_name = %L where id = %L', 'gpt-5.5', run_id), '23514',
  'Run model must match the pinned routing configuration.',
  'a routed service stage run cannot move to the definition model') from service_stage_attempt;
select pg_temp.finish_job(job_id) from service_stage_attempt;

-- Session scope: the routed run resolves its provider and MCP credentials on the
-- admitted routing.
create temp table service_routed_attempt as select * from pg_temp.service_attempt('service-routed', 'gpt-5.5-routed');
select is(pg_temp.manifest_link(run_id), format('%s/', pg_temp.sid('service-routed')),
  'session scope: the service manifest links the admission decision') from service_routed_attempt;
select is(pg_temp.credential(job_id, run_id), 'codex/synthetic-provider-material',
  'session scope: a routed run resolves its provider credential') from service_routed_attempt;
select is(pg_temp.mcp_material(job_id, run_id), 'synthetic-mcp-material',
  'session scope: a routed run resolves its MCP credentials') from service_routed_attempt;

-- MCP credentials are released to the admitted routed model only. The triggers
-- that stop a run or its manifest from changing model are off here, so the
-- resolver's own check is what refuses.
create function pg_temp.mcp_material_on(p_job uuid, p_run uuid, p_model text) returns text language plpgsql as $$
begin
  set constraints all immediate;
  alter table public.agent_runs disable trigger user;
  alter table public.session_attempt_manifests disable trigger user;
  update public.agent_runs set model_name = p_model where id = p_run;
  update public.session_attempt_manifests set model_name = p_model where run_id = p_run;
  alter table public.session_attempt_manifests enable trigger user;
  alter table public.agent_runs enable trigger user;
  set constraints all deferred;
  return pg_temp.mcp_material(p_job, p_run);
end;
$$;
select throws_ok(format('select pg_temp.mcp_material_on(%L, %L, %L)', job_id, run_id, model), '42501',
  'The worker does not own a current scoped MCP attempt.',
  format('session scope: a routed run on %s gets no MCP credentials', model))
from service_routed_attempt cross join unnest(array['gpt-5.5', 'gpt-5.5-target', 'gpt-5.5-other']) model;
select is(pg_temp.mcp_material_on(job_id, run_id, 'gpt-5.5-routed'), 'synthetic-mcp-material',
  'session scope: only the admitted routed model gets them') from service_routed_attempt;
select pg_temp.finish_job(job_id) from service_routed_attempt;

-- A session-wide override replaces the admitted execution.
insert into public.factory_routing_activations(workspace_id, factory_id, activation_number, revision_id, draft_id,
  draft_digest, benchmark_evidence_draft_id, reviewed_by_member_id, reviewed_targets)
select workspace_id, factory_id, 1, pg_temp.rid(250), pg_temp.rid(801), repeat('c', 64), pg_temp.rid(801),
  pg_temp.rid(202), '[]'::jsonb from principal;
insert into public.session_factory_routing_overrides(session_id, workspace_id, factory_id, activation_number, rule_id,
  target, actor_member_id, reason, routing_execution)
select pg_temp.sid('service-override'), workspace_id, factory_id, 1, pg_temp.rid(705), 'primary', pg_temp.rid(202),
  'Session-wide override', pg_temp.service_execution('gpt-5.5-override')
from principal;
create temp table service_override_attempt as select * from pg_temp.service_attempt('service-override', 'gpt-5.5-override');
select is(pg_temp.mcp_material(job_id, run_id), 'synthetic-mcp-material',
  'session scope: an overridden run resolves its MCP credentials on the override') from service_override_attempt;
select pg_temp.finish_job(job_id) from service_override_attempt;

create temp table service_plain_attempt as select * from pg_temp.service_attempt('service-plain', 'gpt-5.5');
select is(pg_temp.credential(job_id, run_id), 'codex/synthetic-provider-material',
  'session scope: an unrouted run resolves its provider credential') from service_plain_attempt;
select is(pg_temp.mcp_material(job_id, run_id), 'synthetic-mcp-material',
  'session scope: an unrouted run resolves its MCP credentials') from service_plain_attempt;
select pg_temp.finish_job(job_id) from service_plain_attempt;

-- Overrides ------------------------------------------------------------------------------------
--
-- A session-scoped admission applies only a session-wide override (null
-- stage); a stage-specific override is ignored for every stage.
create function pg_temp.effective(p_label text, p_stage integer) returns jsonb language sql stable as $$
  select internal.effective_factory_routing_execution(pg_temp.rid(10), pg_temp.factory(), pg_temp.sid(p_label),
    case when p_stage is not null then pg_temp.rid(p_stage) end)
$$;
insert into public.factory_routing_activations(workspace_id, factory_id, activation_number, revision_id, draft_id,
  draft_digest, benchmark_evidence_draft_id, reviewed_by_member_id, reviewed_targets)
select workspace_id, factory_id, 1, pg_temp.rid(600), pg_temp.rid(800), repeat('c', 64), pg_temp.rid(800),
  pg_temp.rid(11), '[]'::jsonb from fixture_scope;
insert into public.session_factory_routing_overrides(session_id, workspace_id, factory_id, activation_number, rule_id,
  target, actor_member_id, reason, routing_execution, stage_id)
select pg_temp.sid('routed'), workspace_id, factory_id, 1, pg_temp.rid(704), 'primary', pg_temp.rid(11),
  'Stage-specific override', pg_temp.execution('gpt-5.5-override', 'override-key'), pg_temp.rid(22)
from fixture_scope;
select is((select array_agg(pg_temp.effective('routed', stage) = pg_temp.execution('gpt-5.5-routed', 'session-key')
    order by stage nulls first) from unnest(array[null, 21, 22, 23]) stage),
  array[true, true, true, true],
  'session scope: an override with a stage is ignored for every stage');
set constraints public.session_factory_routing_overr_workspace_id_factory_id_acti_fkey immediate;
alter table public.session_factory_routing_overrides disable trigger preserve_factory_routing_override;
update public.session_factory_routing_overrides set stage_id = null where session_id = pg_temp.sid('routed');
alter table public.session_factory_routing_overrides enable trigger preserve_factory_routing_override;
set constraints public.session_factory_routing_overr_workspace_id_factory_id_acti_fkey deferred;
select is((select array_agg(pg_temp.effective('routed', stage) = pg_temp.execution('gpt-5.5-override', 'override-key')
    order by stage nulls first) from unnest(array[null, 21, 22, 23]) stage),
  array[true, true, true, true],
  'session scope: a session-wide override still wins for every stage');

select * from finish();
rollback;
