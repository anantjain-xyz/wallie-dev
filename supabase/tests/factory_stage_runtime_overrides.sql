begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';
set local request.jwt.claim.sub = '58800000-0000-4000-8000-000000000001';

select public.set_git_continuity_release(true, revision, 'Stage runtime override fixture')
from public.get_git_continuity_release_state() where not enabled;

create function pg_temp.rid(slot integer) returns uuid language sql immutable as $$
  select ('58800000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;

-- Pure helpers ---------------------------------------------------------------

create function pg_temp.helper_definition(p_override jsonb default null, p_extra jsonb default '{}'::jsonb)
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'agent', jsonb_build_object('provider', 'codex', 'model', 'gpt-5.5', 'effort', 'high', 'maxRetries', 2),
    'stages', jsonb_build_array(
      jsonb_build_object('id', pg_temp.rid(901), 'slug', 'plan')
        || case when p_override is null then '{}'::jsonb else jsonb_build_object('agent', p_override) end,
      jsonb_build_object('id', pg_temp.rid(902), 'slug', 'build'))
  ) || p_extra
$$;

select is(internal.factory_definition_stage_agent(pg_temp.helper_definition(), pg_temp.rid(901)),
  '{"provider":"codex","model":"gpt-5.5","effort":"high"}'::jsonb,
  'a stage without an override uses the definition agent runtime');
select is(internal.factory_definition_stage_agent(
    pg_temp.helper_definition('{"provider":"claude-code","model":"claude-sonnet-4-5","effort":null}'), pg_temp.rid(901)),
  '{"provider":"claude-code","model":"claude-sonnet-4-5","effort":null}'::jsonb,
  'a stage override replaces provider, model and effort without inheriting effort');
select is(internal.factory_definition_stage_agent(
    pg_temp.helper_definition('{"provider":"claude-code","model":"claude-sonnet-4-5"}'), pg_temp.rid(901))->'effort',
  'null'::jsonb, 'an override without effort resolves a null effort');
select is(internal.factory_definition_stage_agent(
    pg_temp.helper_definition('{"provider":"claude-code","model":"claude-sonnet-4-5","effort":null}'), pg_temp.rid(902)),
  '{"provider":"codex","model":"gpt-5.5","effort":"high"}'::jsonb,
  'an override applies only to its own stage');
select is(internal.factory_definition_stage_agent('{"stages":[]}'::jsonb, pg_temp.rid(901)),
  '{"provider":null,"model":null,"effort":null}'::jsonb,
  'a definition without an agent resolves the same absent runtime as before');
select is(array(select row(provider, model)::text from internal.factory_definition_runtimes(pg_temp.helper_definition())),
  array['(codex,gpt-5.5)'], 'a definition without overrides declares only its agent runtime');
select is(array(select row(provider, model)::text from internal.factory_definition_runtimes(
    pg_temp.helper_definition('{"provider":"claude-code","model":"claude-sonnet-4-5","effort":null}'))),
  array['(claude-code,claude-sonnet-4-5)', '(codex,gpt-5.5)'], 'distinct runtimes include every stage override');
select is(array(select row(provider, model)::text from internal.factory_definition_runtimes(
    pg_temp.helper_definition('{"provider":"codex","model":"gpt-5.5","effort":"low"}'))),
  array['(codex,gpt-5.5)'], 'an override differing only in effort adds no runtime');
select ok(not internal.factory_definition_has_stage_agent_override(pg_temp.helper_definition())
  and internal.factory_definition_has_stage_agent_override(
    pg_temp.helper_definition('{"provider":"codex","model":"gpt-5.5-mini","effort":null}')),
  'override detection distinguishes definitions');

select lives_ok($$select internal.assert_factory_definition_stage_agents(pg_temp.helper_definition(
    p_extra => '{"modelRouting":{"rules":[]},"executionGrant":{},"credentialBindingId":"x"}'))$$,
  'restrictions do not affect a definition without overrides');
select throws_ok($$select internal.assert_factory_definition_stage_agents(pg_temp.helper_definition(
    '{"provider":"claude-code","model":"claude-sonnet-4-5","effort":null}', '{"modelRouting":{"rules":[]}}'))$$,
  'PT422', 'Model routing cannot be combined with a stage runtime override.',
  'model routing and a stage override cannot be combined');
select throws_ok($$select internal.assert_factory_definition_stage_agents(pg_temp.helper_definition(
    '{"provider":"claude-code","model":"claude-sonnet-4-5","effort":null}', '{"executionGrant":{"id":"x"}}'))$$,
  'PT422', 'A stage runtime override must keep the factory harness when the definition uses a service credential, an execution grant, or remote tools.',
  'an execution grant keeps one harness');
select throws_ok($$select internal.assert_factory_definition_stage_agents(pg_temp.helper_definition(
    '{"provider":"claude-code","model":"claude-sonnet-4-5","effort":null}',
    '{"mcpManifest":{"servers":[{"id":"docs"}]}}'))$$,
  'PT422', null, 'remote tools keep one harness');
select lives_ok($$select internal.assert_factory_definition_stage_agents(pg_temp.helper_definition(
    '{"provider":"codex","model":"gpt-5.5-mini","effort":null}', '{"executionGrant":{"id":"x"},"credentialBindingId":"x"}'))$$,
  'a service-backed definition may override the model with the same harness');
select throws_ok($$select internal.assert_factory_definition_stage_agents(jsonb_build_object(
    'credentialBindingId', 'x', 'agent', jsonb_build_object('provider', 'opencode', 'model', 'openrouter/qwen/qwen3'),
    'stages', jsonb_build_array(jsonb_build_object('id', pg_temp.rid(901),
      'agent', jsonb_build_object('provider', 'opencode', 'model', 'anthropic/claude-sonnet-4-5', 'effort', null)))))$$,
  'PT422', 'A stage runtime override must keep the OpenCode provider of the service credential.',
  'an OpenCode credential binding keeps its provider id');
select lives_ok($$select internal.assert_factory_definition_stage_agents(jsonb_build_object(
    'credentialBindingId', 'x', 'agent', jsonb_build_object('provider', 'opencode', 'model', 'openrouter/qwen/qwen3'),
    'stages', jsonb_build_array(jsonb_build_object('id', pg_temp.rid(901),
      'agent', jsonb_build_object('provider', 'opencode', 'model', 'openrouter/~deepseek/deepseek-flash-latest', 'effort', null)))))$$,
  'an OpenCode credential binding allows another model from the same provider id');
select throws_ok($$select internal.assert_factory_definition_stage_agents(pg_temp.helper_definition(
    '{"provider":"codex","model":" ","effort":null}'))$$,
  'PT422', 'A stage runtime override is invalid.', 'a blank override model is rejected');
select throws_ok($$select internal.assert_factory_definition_stage_agents(pg_temp.helper_definition(
    '{"provider":"codex","model":"gpt-5.5","effort":null,"maxRetries":9}'))$$,
  'PT422', 'A stage runtime override is invalid.', 'an override cannot carry definition-level limits');
select throws_ok($$select internal.assert_factory_definition_stage_agents(pg_temp.helper_definition(
    '{"provider":" codex","model":"gpt-5.5","effort":null}'))$$,
  'PT422', 'A stage runtime override is invalid.', 'an override provider with surrounding whitespace is rejected');
select throws_ok($$select internal.assert_factory_definition_stage_agents(pg_temp.helper_definition(
    '{"provider":"codex","model":"gpt-5.5 ","effort":null}'))$$,
  'PT422', 'A stage runtime override is invalid.', 'an override model with surrounding whitespace is rejected');
select is(internal.factory_definition_stage_agent(jsonb_build_object(
    'agent', jsonb_build_object('provider', 'codex', 'model', 'gpt-5.5'),
    'stages', jsonb_build_array(jsonb_build_object('id', upper(pg_temp.rid(901)::text),
      'agent', jsonb_build_object('provider', 'claude-code', 'model', 'claude-sonnet-4-5', 'effort', null)))),
    pg_temp.rid(901)),
  '{"provider":"claude-code","model":"claude-sonnet-4-5","effort":null}'::jsonb,
  'an uppercase stored stage id still resolves its override');
select is(internal.factory_definition_stage_agent(jsonb_build_object(
    'agent', jsonb_build_object('provider', 'codex', 'model', 'gpt-5.5'),
    'stages', jsonb_build_array(jsonb_build_object('id', '{' || replace(pg_temp.rid(901)::text, '-', '') || '}',
      'agent', jsonb_build_object('provider', 'claude-code', 'model', 'claude-sonnet-4-5', 'effort', null)))),
    pg_temp.rid(901))->>'provider',
  'claude-code', 'a braced stage id without hyphens still resolves its override');
select is(internal.factory_definition_stage_agent(jsonb_build_object(
    'agent', jsonb_build_object('provider', 'codex', 'model', 'gpt-5.5'),
    'stages', jsonb_build_array(jsonb_build_object('id', 'not-a-uuid',
      'agent', jsonb_build_object('provider', 'claude-code', 'model', 'claude-sonnet-4-5', 'effort', null)))),
    pg_temp.rid(901))->>'provider',
  'codex', 'a malformed stage id never raises inside the resolver');

-- Human-credential fixture ------------------------------------------------------

insert into auth.users(id, email) values
  (pg_temp.rid(1), 'stage-runtime-owner@example.test'),
  (pg_temp.rid(2), 'stage-runtime-member@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.rid(10), 'stage-runtime-test', 'Stage runtime overrides');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.rid(11), pg_temp.rid(10), pg_temp.rid(1), 'human', 'owner'),
  (pg_temp.rid(12), pg_temp.rid(10), pg_temp.rid(2), 'human', 'member');
insert into public.pipelines(id, workspace_id, name, is_default) values (pg_temp.rid(20), pg_temp.rid(10), 'Pipeline', true);
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name) values
  (pg_temp.rid(21), pg_temp.rid(20), pg_temp.rid(10), 1, 'plan', 'Plan'),
  (pg_temp.rid(22), pg_temp.rid(20), pg_temp.rid(10), 2, 'build', 'Build');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type,
  target_name, permissions) values
  (pg_temp.rid(30), pg_temp.rid(10), 58800001, 'https://github.com/settings/installations/58800001', 5880,
   'Organization', 'fixture', '{"contents":"write","pull_requests":"write"}');
insert into public.github_repositories(id, workspace_id, github_installation_id, repo_id, name, full_name, private,
  html_url, default_branch) values
  (pg_temp.rid(31), pg_temp.rid(10), pg_temp.rid(30), 58800011, 'stage-runtime', 'fixture/stage-runtime', true,
   'https://github.com/fixture/stage-runtime', 'main');
insert into public.user_codex_credentials(user_id, credential_type, encrypted_credential) values
  (pg_temp.rid(1), 'platform_api_key', 'stage-runtime-owner-ciphertext'),
  (pg_temp.rid(2), 'platform_api_key', 'stage-runtime-member-ciphertext');
insert into public.workspace_sandbox_settings(workspace_id, active_provider) values (pg_temp.rid(10), 'e2b')
  on conflict (workspace_id) do update set active_provider = excluded.active_provider;
insert into public.workspace_e2b_sandbox_connections(workspace_id, encrypted_api_key)
  values (pg_temp.rid(10), 'stage-runtime-ciphertext');

create function pg_temp.probes() returns text[] language sql immutable as $$
  select array['git','node','packageManager','agentCli','playwrightPackage','chromium','screenshotSmoke']::text[]
$$;
create function pg_temp.definition(p_override jsonb default null) returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'schemaVersion', 1, 'kind', 'serial', 'sandboxProvider', 'e2b',
    'pipelineId', pg_temp.rid(20), 'repositoryId', pg_temp.rid(31),
    'executionPolicyRevisionId', null, 'deliveryPolicyRevisionId', null,
    'skillIds', '[]'::jsonb, 'toolIds', '[]'::jsonb, 'operatingRulesMd', '', 'operatingRuleStageIds', '[]'::jsonb,
    'agent', jsonb_build_object('provider', 'codex', 'model', 'gpt-5.5', 'effort', 'high',
      'concurrencyLimit', 1, 'stallTimeoutMs', 900000, 'maxRetries', 3, 'maxTurns', 5),
    'stages', jsonb_build_array(
      jsonb_build_object('id', pg_temp.rid(21), 'slug', 'plan', 'name', 'Plan', 'description', '',
        'promptTemplateMd', 'Plan {{session.title}}.', 'anyoneCanApprove', true,
        'previousStageIds', '[]'::jsonb, 'approverMemberIds', '[]'::jsonb)
        || case when p_override is null then '{}'::jsonb else jsonb_build_object('agent', p_override) end,
      jsonb_build_object('id', pg_temp.rid(22), 'slug', 'build', 'name', 'Build', 'description', '',
        'promptTemplateMd', 'Build {{session.title}}.', 'anyoneCanApprove', true,
        'previousStageIds', '[]'::jsonb, 'approverMemberIds', '[]'::jsonb)))
$$;
create function pg_temp.claude_definition() returns jsonb language sql immutable as $$
  select pg_temp.definition('{"provider":"claude-code","model":"claude-sonnet-4-5","effort":null}')
$$;
create function pg_temp.digest(p_definition jsonb) returns text language sql immutable as $$
  select encode(sha256(convert_to(p_definition::text, 'UTF8')), 'hex')
$$;
create function pg_temp.probe(p_definition jsonb, p_provider text, p_model text, p_ok boolean default true,
  p_digest boolean default true, p_caps text[] default pg_temp.probes()) returns void language sql as $$
  insert into public.sandbox_capability_checks(workspace_id, github_repository_id, status, capabilities,
    sandbox_provider, agent_provider, agent_model, sandbox_connection_revision, factory_definition_digest, checked_at)
  select c.workspace_id, pg_temp.rid(31), case when p_ok then 'success' else 'error' end,
    (select jsonb_object_agg(probe, jsonb_build_object('ok', p_ok, 'detail', null)) from unnest(p_caps) probe),
    'e2b', p_provider, p_model, c.connection_revision,
    case when p_digest then pg_temp.digest(p_definition) end, clock_timestamp()
  from public.workspace_e2b_sandbox_connections c where c.workspace_id = pg_temp.rid(10);
$$;
create function pg_temp.authority(p_definition jsonb, p_required text[] default pg_temp.probes()) returns void
language sql as $$
  select internal.assert_factory_authority(pg_temp.rid(10), pg_temp.rid(1), p_definition,
    pg_temp.digest(p_definition), array['e2b'], p_required, '{}'::jsonb)
$$;

-- Authority covers every distinct runtime.
select throws_ok($$select pg_temp.authority(pg_temp.definition())$$, 'PT422',
  'A current capability check is required for this repository, sandbox, and agent.',
  'a definition without overrides still requires its agent probe');
select pg_temp.probe(pg_temp.definition(), 'codex', 'gpt-5.5', p_digest => false);
select lives_ok($$select pg_temp.authority(pg_temp.definition())$$,
  'a definition without overrides accepts the same live probe and credential as before');

select pg_temp.probe(pg_temp.claude_definition(), 'codex', 'gpt-5.5');
select throws_ok($$select pg_temp.authority(pg_temp.claude_definition())$$, 'PT422',
  'A current capability check is required for this repository, sandbox, and agent.',
  'an override runtime without its own probe cannot be published');
select pg_temp.probe(pg_temp.claude_definition(), 'claude-code', 'claude-sonnet-4-5');
select throws_ok($$select pg_temp.authority(pg_temp.claude_definition())$$, 'PT422',
  'A current personal credential is required for this agent.',
  'the human credential path requires a credential for the override runtime');
insert into public.user_claude_code_credentials(user_id, encrypted_api_key)
  values (pg_temp.rid(1), 'stage-runtime-claude-ciphertext');
select lives_ok($$select pg_temp.authority(pg_temp.claude_definition())$$,
  'a current probe and credential for every runtime authorize the definition');
select pg_temp.probe(pg_temp.claude_definition(), 'claude-code', 'claude-sonnet-4-5', p_ok => false);
select throws_ok($$select pg_temp.authority(pg_temp.claude_definition())$$, 'PT422',
  'A current capability check is required for this repository, sandbox, and agent.',
  'the latest probe of each runtime decides, independent of other runtimes');
select pg_temp.probe(pg_temp.claude_definition(), 'claude-code', 'claude-sonnet-4-5');
select pg_temp.probe(pg_temp.claude_definition(), 'codex', 'gpt-5.5', p_ok => false);
select throws_ok($$select pg_temp.authority(pg_temp.claude_definition())$$, 'PT422',
  'A current capability check is required for this repository, sandbox, and agent.',
  'a failing newer probe of the definition agent still blocks publication');
select pg_temp.probe(pg_temp.claude_definition(), 'codex', 'gpt-5.5');
select throws_ok($$select pg_temp.authority(pg_temp.claude_definition() || '{"modelRouting":{"rules":[]}}')$$,
  'PT422', 'Model routing cannot be combined with a stage runtime override.',
  'authority rejects model routing combined with a stage override');

-- A check proves only the runtime it tested. An edit gives the definition a new
-- digest, so a workspace check for the same runtime stands in until it has its own.
create function pg_temp.edited(p_rules text) returns jsonb language sql immutable as $$
  select pg_temp.definition() || jsonb_build_object('operatingRulesMd', p_rules)
$$;
select pg_temp.probe(null, 'codex', 'gpt-5.5', p_digest => false);
select pg_temp.probe(null, 'claude-code', 'claude-sonnet-4-5', p_digest => false);
select lives_ok($$select pg_temp.authority(pg_temp.edited('Workspace moved on.'))$$,
  'a workspace check still proves its runtime after the workspace checked another runtime');
select throws_ok($$select pg_temp.authority(pg_temp.definition()
    || '{"agent":{"provider":"codex","model":"gpt-5.5-mini"}}')$$, 'PT422',
  'A current capability check is required for this repository, sandbox, and agent.',
  'a check of another runtime is no proof for a runtime nobody checked');

select pg_temp.probe(pg_temp.edited('Checked before the connection changed.'), 'codex', 'gpt-5.5');
update public.sandbox_capability_checks set sandbox_connection_revision = gen_random_uuid()
where factory_definition_digest = pg_temp.digest(pg_temp.edited('Checked before the connection changed.'));
select lives_ok($$select pg_temp.authority(pg_temp.edited('Checked before the connection changed.'))$$,
  'a definition''s check from an earlier connection does not hide a workspace check of the current one');

select pg_temp.probe(pg_temp.edited('Failed its own check.'), 'codex', 'gpt-5.5', p_ok => false);
select pg_temp.probe(null, 'codex', 'gpt-5.5', p_digest => false);
select throws_ok($$select pg_temp.authority(pg_temp.edited('Failed its own check.'))$$, 'PT422',
  'A current capability check is required for this repository, sandbox, and agent.',
  'a definition''s own failed check decides before a workspace check of the same runtime');

select pg_temp.probe(null, 'codex', 'gpt-5.5', p_ok => false, p_digest => false);
select throws_ok($$select pg_temp.authority(pg_temp.edited('Workspace moved on.'))$$, 'PT422',
  'A current capability check is required for this repository, sandbox, and agent.',
  'the latest workspace check of the runtime decides, not an older one that passed');
select pg_temp.probe(null, 'codex', 'gpt-5.5', p_digest => false);
update public.workspace_e2b_sandbox_connections set encrypted_api_key = 'stage-runtime-rotated'
where workspace_id = pg_temp.rid(10);
select throws_ok($$select pg_temp.authority(pg_temp.edited('Workspace moved on.'))$$, 'PT422',
  'A current capability check is required for this repository, sandbox, and agent.',
  'a check made with a replaced sandbox connection proves nothing about the new one');

-- Required probes may be scoped to one agent provider.
create function pg_temp.opencode_definition() returns jsonb language sql immutable as $$
  select pg_temp.definition('{"provider":"opencode","model":"opencode/qwen3-coder","effort":null}')
$$;
insert into public.user_opencode_credentials(user_id, encrypted_api_key)
  values (pg_temp.rid(1), 'stage-runtime-opencode-ciphertext');
select pg_temp.probe(pg_temp.opencode_definition(), 'codex', 'gpt-5.5',
  p_caps => pg_temp.probes() || 'codexExternalSandbox'::text);
select pg_temp.probe(pg_temp.opencode_definition(), 'opencode', 'opencode/qwen3-coder');
select lives_ok($$select pg_temp.authority(pg_temp.opencode_definition(),
    pg_temp.probes() || 'codex:codexExternalSandbox'::text)$$,
  'a provider-scoped probe is required only on that provider''s receipt');
select lives_ok($$select pg_temp.authority(pg_temp.opencode_definition(),
    pg_temp.probes() || 'cursor:cursorOnlyProbe'::text)$$,
  'a probe scoped to an undeclared provider is not required');
select throws_ok($$select pg_temp.authority(pg_temp.opencode_definition(),
    pg_temp.probes() || 'codexExternalSandbox'::text)$$, 'PT422',
  'A current capability check is required for this repository, sandbox, and agent.',
  'an unscoped probe is still required on every runtime receipt');
select throws_ok(format('select pg_temp.authority(pg_temp.opencode_definition(), pg_temp.probes() || %L::text)', entry),
  'PT422', 'A current capability check is required for this repository, sandbox, and agent.',
  format('a malformed scoped probe %s fails closed', entry))
from unnest(array[':git', 'codex:', 'codex:git:extra', 'opencode::git']) entry;
select pg_temp.probe(pg_temp.opencode_definition(), 'codex', 'gpt-5.5');
select throws_ok($$select pg_temp.authority(pg_temp.opencode_definition(),
    pg_temp.probes() || 'codex:codexExternalSandbox'::text)$$, 'PT422',
  'A current capability check is required for this repository, sandbox, and agent.',
  'a scoped probe missing from its provider''s latest receipt blocks publication');

-- Capability-check reservations accept any declared runtime.
insert into public.factory_definition_revisions(workspace_id, factory_id, schema_version, definition_json,
  canonical_digest, created_by)
select f.workspace_id, f.id, 1, pg_temp.claude_definition()::text, pg_temp.digest(pg_temp.claude_definition()), pg_temp.rid(1)
from public.factories f where f.workspace_id = pg_temp.rid(10) and f.is_default;
create function pg_temp.start_probe(p_provider text, p_model text) returns public.sandbox_capability_checks
language sql as $$
  select public.start_factory_definition_capability_check(pg_temp.rid(10), pg_temp.rid(31), pg_temp.rid(1),
    'e2b', p_provider, p_model, pg_temp.digest(pg_temp.claude_definition()))
$$;
select is((select (agent_provider, agent_model, status, factory_definition_digest)::text
    from pg_temp.start_probe('claude-code', 'claude-sonnet-4-5')),
  (select ('claude-code', 'claude-sonnet-4-5', 'running', pg_temp.digest(pg_temp.claude_definition()))::text),
  'a capability check can reserve a stage override runtime');
select is((select agent_provider from pg_temp.start_probe('codex', 'gpt-5.5')), 'codex',
  'a capability check can still reserve the definition agent runtime');
select throws_ok($$select pg_temp.start_probe('cursor', 'composer-1')$$, 'P0002', null,
  'a capability check cannot reserve a runtime the definition does not declare');

-- Admission stamps the first stage's effective runtime.
insert into public.factory_definition_activations(workspace_id, factory_id, revision_id, activation_number, created_by)
select r.workspace_id, r.factory_id, r.id, 1, pg_temp.rid(1) from public.factory_definition_revisions r
where r.workspace_id = pg_temp.rid(10);
create function pg_temp.admit(p_member integer, p_title text)
returns table(session_id uuid, job_id uuid, run_id uuid) language sql as $$
  select created.session_id, created.job_id, created.run_id from public.create_session_with_first_job(
    pg_temp.rid(10), pg_temp.rid(p_member), p_title, 'Stage runtime fixture', 'cursor', 'ignored-by-pinned-admission',
    session_github_repository_id => pg_temp.rid(31)) created
$$;
select throws_ok($$select * from pg_temp.admit(12, 'Missing override credential')$$, 'PT422',
  'A current personal credential is required for this agent.',
  'a creator without a credential for every runtime cannot admit the session');
create temp table admitted as select * from pg_temp.admit(11, 'Override admission');
select is((select (run.model_provider, run.model_name, input.model_provider, input.model_name)::text
    from admitted join public.agent_runs run on run.id = admitted.run_id
    join public.session_factory_admission_inputs input on input.session_id = admitted.session_id),
  '(claude-code,claude-sonnet-4-5,claude-code,claude-sonnet-4-5)',
  'admission stamps the first stage effective runtime on the run and admission receipt');

-- Queue producers stamp the queued stage's runtime, not the caller's values.
update public.agent_runs set status = 'canceled', finished_at = clock_timestamp()
where id = (select run_id from admitted);
update public.agent_jobs set status = 'canceled' where id = (select job_id from admitted);
create temp table requeued as select queued.* from admitted cross join lateral public.enqueue_session_job_with_run(
  admitted.session_id, pg_temp.rid(10), pg_temp.rid(21), null, 'manual_run', 'cursor', 'composer-1', 'code') queued;
select is((select (run.model_provider, run.model_name)::text from requeued join public.agent_runs run on run.id = requeued.run_id),
  '(claude-code,claude-sonnet-4-5)', 'enqueue stamps the overridden stage runtime');
update public.agent_runs set status = 'canceled', finished_at = clock_timestamp()
where id = (select run_id from requeued);
update public.agent_jobs set status = 'canceled' where id = (select job_id from requeued);
update public.sessions set current_stage_id = pg_temp.rid(22) where id = (select session_id from admitted);
create temp table build_queued as select queued.* from admitted cross join lateral public.enqueue_session_job_with_run(
  admitted.session_id, pg_temp.rid(10), pg_temp.rid(22), null, 'manual_run', 'cursor', 'composer-1', 'code') queued;
select is((select (run.model_provider, run.model_name)::text from build_queued join public.agent_runs run on run.id = build_queued.run_id),
  '(codex,gpt-5.5)', 'enqueue stamps the definition agent for a stage without an override');

-- Benchmark comparisons need one runtime.
insert into public.workspace_vercel_sandbox_connections(workspace_id, encrypted_token, team_id, project_id,
  connection_revision, status)
values (pg_temp.rid(10), 'fixture', 'team_stage_runtime', 'prj_stage_runtime', pg_temp.rid(500), 'connected');
update public.github_repositories set factory_id = f.id from public.factories f
where github_repositories.id = pg_temp.rid(31) and f.workspace_id = pg_temp.rid(10) and f.is_default
  and github_repositories.factory_id is distinct from f.id;
insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json,
  canonical_digest, created_by)
select pg_temp.rid(500 + variant.slot), f.workspace_id, f.id, 1, variant.body::text, pg_temp.digest(variant.body), pg_temp.rid(1)
from public.factories f cross join lateral (values
  (1, pg_temp.definition() || '{"sandboxProvider":"vercel","agent":{"provider":"codex","model":"gpt-4.1-2025-04-14"}}'),
  (2, pg_temp.definition('{"provider":"codex","model":"gpt-5-mini-2025-08-07","effort":null}')
    || '{"sandboxProvider":"vercel","agent":{"provider":"codex","model":"gpt-4.1-2025-04-14"}}')
) variant(slot, body)
where f.workspace_id = pg_temp.rid(10) and f.is_default;
insert into public.sandbox_capability_checks(workspace_id, github_repository_id, agent_provider, agent_model,
  sandbox_provider, sandbox_id, sandbox_connection_revision, sandbox_vercel_team_id, sandbox_vercel_project_id,
  status, capabilities)
values (pg_temp.rid(10), pg_temp.rid(31), 'codex', 'gpt-4.1-2025-04-14', 'vercel', 'sbx_stage_runtime', pg_temp.rid(500),
  'team_stage_runtime', 'prj_stage_runtime', 'success',
  (select jsonb_object_agg(key, jsonb_build_object('ok', true, 'detail', 'codex-cli 0.88.0'))
    from unnest(array['agentCli','git','node','packageManager','playwrightPackage','chromium',
      'screenshotSmoke','codexExternalSandbox']) capability(key)));
select is((select profile.unavailable_reason from public.factories f
    cross join lateral internal.factory_benchmark_node_axis_profiles(f.workspace_id, f.id, gen_random_uuid(),
      array[pg_temp.rid(502)]) profile where f.workspace_id = pg_temp.rid(10) and f.is_default),
  'This definition overrides the runtime for a stage. Comparisons need one runtime.',
  'a definition with a stage override is not a comparison candidate');
create temp table baseline_profiles as
select profile.* from public.factories f
cross join lateral internal.factory_benchmark_node_axis_profiles(f.workspace_id, f.id, gen_random_uuid(),
  array[pg_temp.rid(501)]) profile where f.workspace_id = pg_temp.rid(10) and f.is_default;
select is((select count(*) from baseline_profiles where definition_id = pg_temp.rid(501)), 1::bigint,
  'the definition without overrides has exactly one comparison profile');
select ok((select bool_and(unavailable_reason is null) from baseline_profiles where definition_id = pg_temp.rid(501)),
  'a definition without overrides remains a comparison candidate');

-- Attempt start requires a stage override's own runtime.
create function pg_temp.start_attempt(p_job uuid, p_provider text, p_model text) returns uuid language plpgsql as $$
declare owner public.sessions;
begin
  update public.agent_jobs j set git_continuity_release_revision = (select revision from public.get_git_continuity_release_state()),
    status = 'running', attempt_count = 1 where j.id = p_job;
  select s.* into strict owner from public.sessions s join public.agent_jobs j on j.session_id = s.id where j.id = p_job;
  return public.start_session_job_attempt(p_job, 1, owner.current_stage_id, owner.current_artifact_version,
    p_provider, p_model, 'code', 'wallie/stage-runtime-attempt-' || p_job::text);
end;
$$;
create temp table attempt_session as select * from pg_temp.admit(11, 'Attempt start');
select throws_ok(format('select pg_temp.start_attempt(%L, %L, %L)', job_id, 'codex', 'gpt-5.5'),
  '23514', 'This worker cannot run the stage''s pinned runtime.',
  'a worker that starts an overridden stage on the definition model is rejected') from attempt_session;
select isnt((select pg_temp.start_attempt(job_id, 'claude-code', 'claude-sonnet-4-5') from attempt_session), null::uuid,
  'a worker on the stage override runtime starts the attempt');
select is((select (model_provider, model_name)::text from public.agent_runs
    where agent_job_id = (select job_id from attempt_session) and attempt_count = 1),
  '(claude-code,claude-sonnet-4-5)', 'the started run records the override runtime');
select isnt((select pg_temp.start_attempt(job_id, 'codex', 'gpt-5.5') from build_queued), null::uuid,
  'a stage without an override in the same definition starts on the definition model as before');

-- Service-credential fixture ----------------------------------------------------

insert into public.workspaces(id, slug, name) values (pg_temp.rid(60), 'stage-runtime-service', 'Stage runtime service');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.rid(61), pg_temp.rid(60), pg_temp.rid(1), 'human', 'owner'),
  (pg_temp.rid(62), pg_temp.rid(60), pg_temp.rid(2), 'human', 'member');
insert into public.pipelines(id, workspace_id, name, is_default) values (pg_temp.rid(41), pg_temp.rid(60), 'Service pipeline', true);
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name) values
  (pg_temp.rid(42), pg_temp.rid(41), pg_temp.rid(60), 1, 'service-build', 'Build');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type,
  target_name, permissions) values
  (pg_temp.rid(63), pg_temp.rid(60), 58800063, 'https://github.com/settings/installations/58800063', 5881,
   'Organization', 'fixture', '{"contents":"write","pull_requests":"write"}');
insert into public.github_repositories(id, workspace_id, github_installation_id, repo_id, name, full_name, private,
  html_url, default_branch) values
  (pg_temp.rid(43), pg_temp.rid(60), pg_temp.rid(63), 58800043, 'service-writer', 'fixture/service-writer', true,
   'https://github.com/fixture/service-writer', 'main');
insert into public.execution_policy_revisions(id, workspace_id, revision, requirements, created_by) values
  (pg_temp.rid(40), pg_temp.rid(60), 1,
   '{"version":1,"maxRepairAttempts":2,"maxExecutionMs":300000,"maxTotalTokens":10000,"maxCostUsd":5}', pg_temp.rid(1));
create temp table service_factory as
select factory.* from public.factories factory where factory.workspace_id = pg_temp.rid(60) and factory.is_default;
create temp table principal as
select principal.* from service_factory factory cross join lateral public.create_service_principal(
  factory.workspace_id, factory.id, pg_temp.rid(1), 'Fixture service', 'stage-runtime-service') principal;
create temp table grant_v1 as
select approved.* from principal cross join lateral public.approve_factory_execution_grant(principal.workspace_id,
  principal.factory_id, pg_temp.rid(1), principal.id, pg_temp.rid(43), '{}'::uuid[], '{}'::text[], pg_temp.rid(40),
  pg_temp.rid(61), clock_timestamp() + interval '10 minutes', 0) approved;
create temp table fixture_agent as
select agent.id, revision.id as revision_id, revision.prompt_md, revision.prompt_sha256
from public.factory_agents agent join principal using (workspace_id, factory_id)
join public.factory_agent_prompt_revisions revision on revision.agent_id = agent.id and revision.revision_number = 1
where agent.is_default;
insert into public.workspace_secrets(id, workspace_id, key, encrypted_value, value_preview) values
  (pg_temp.rid(44), pg_temp.rid(60), 'STAGE_RUNTIME_PROVIDER_KEY', 'synthetic-stage-runtime-material', '...fixture');
create temp table binding_v1 as
select binding.* from principal cross join grant_v1 cross join fixture_agent agent
cross join lateral public.create_factory_secret_binding(principal.workspace_id, principal.factory_id, pg_temp.rid(1),
  grant_v1.id, grant_v1.version, agent.id, 'codex', pg_temp.rid(44)) binding;

create function pg_temp.service_definition(p_override jsonb) returns jsonb language sql as $$
  select jsonb_build_object(
    'schemaVersion', 1, 'kind', 'serial', 'pipelineId', pg_temp.rid(41), 'repositoryId', pg_temp.rid(43),
    'executionPolicyRevisionId', pg_temp.rid(40),
    'executionGrant', jsonb_build_object('id', grant_v1.id, 'version', grant_v1.version),
    'credentialBindingId', binding_v1.id,
    'implementationAgent', jsonb_build_object('agentId', agent.id, 'promptRevisionId', agent.revision_id,
      'promptMd', agent.prompt_md, 'promptSha256', agent.prompt_sha256),
    'sandboxProvider', 'e2b',
    'agent', jsonb_build_object('provider', 'codex', 'model', 'gpt-5.5'),
    'stages', jsonb_build_array(jsonb_build_object(
      'id', pg_temp.rid(42), 'slug', 'service-build', 'name', 'Build', 'agent', p_override)))
  from grant_v1 cross join binding_v1 cross join fixture_agent agent
$$;
create function pg_temp.activate_service(p_activation bigint, p_definition jsonb) returns void language sql as $$
  with revision as (
    insert into public.factory_definition_revisions(workspace_id, factory_id, schema_version, definition_json,
      canonical_digest, created_by)
    select workspace_id, id, 1, p_definition::text, pg_temp.digest(p_definition), pg_temp.rid(1) from service_factory
    returning id, workspace_id, factory_id
  )
  insert into public.factory_definition_activations(workspace_id, factory_id, revision_id, activation_number, created_by)
  select workspace_id, factory_id, id, p_activation, pg_temp.rid(1) from revision;
$$;
select throws_ok($$select pg_temp.activate_service(1, pg_temp.service_definition(
    '{"provider":"claude-code","model":"claude-sonnet-4-5","effort":null}'))$$,
  'PT422', 'A stage runtime override must keep the factory harness when the definition uses a service credential, an execution grant, or remote tools.',
  'activation rejects a harness override on a service-backed definition');
select lives_ok($$select pg_temp.activate_service(1, pg_temp.service_definition(
    '{"provider":"codex","model":"gpt-5.5-mini","effort":"low"}'))$$,
  'activation accepts a same-harness model override on a service-backed definition');

create function pg_temp.running_service_run(p_label text, p_model text)
returns table(session_id uuid, job_id uuid, run_id uuid) language plpgsql as $$
declare fixture record; owner public.sessions; started uuid;
begin
  select * into strict fixture from public.create_session_with_first_job(
    pg_temp.rid(60), pg_temp.rid(62), p_label, 'Service stage runtime fixture', 'codex', p_model,
    session_github_repository_id => pg_temp.rid(43));
  select * into strict owner from public.sessions s where s.id = fixture.session_id;
  update public.agent_jobs j set git_continuity_release_revision = (select revision from public.get_git_continuity_release_state()),
    status = 'running', attempt_count = 1 where j.id = fixture.job_id;
  started := public.start_session_job_attempt(fixture.job_id, 1, owner.current_stage_id, owner.current_artifact_version,
    'codex', p_model, 'code', 'wallie/stage-runtime-' || fixture.job_id::text);
  perform public.pin_session_job_git_input(fixture.job_id, 1, started, pg_temp.rid(43), 'main', repeat('a', 40));
  perform public.pin_session_attempt_manifest(fixture.job_id, started, 1, repeat('b', 64), 24, 3,
    repeat('a', 40), '[]', 'workerd', 7, 'low', null);
  return query select fixture.session_id, fixture.job_id, started;
end;
$$;
create temp table override_run as select * from pg_temp.running_service_run('Override model run', 'gpt-5.5-mini');
select ok((select material.encrypted_value = 'synthetic-stage-runtime-material' and material.agent_provider = 'codex'
  from override_run run cross join lateral public.resolve_factory_run_credential(pg_temp.rid(60), run.job_id, run.run_id, 1) material),
  'a run on its stage effective model resolves the scoped credential');
select throws_ok($$select * from pg_temp.running_service_run('Definition model run', 'gpt-5.5')$$,
  '23514', 'This worker cannot run the stage''s pinned runtime.',
  'a service worker cannot start an overridden stage on the definition model');
create temp table mismatched_run as select * from pg_temp.running_service_run('Mismatched model run', 'gpt-5.5-mini');
update public.agent_runs set model_name = 'gpt-5.5' where id = (select run_id from mismatched_run);
select throws_ok(format('select * from public.resolve_factory_run_credential(%L, %L, %L, 1)',
    pg_temp.rid(60), job_id, run_id), '42501', 'The service credential authority is unavailable.',
  'a run on the definition model cannot resolve credentials for an overridden stage')
from mismatched_run;

select * from finish();
rollback;
