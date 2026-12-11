begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';
set local request.jwt.claim.sub = '58900000-0000-4000-8000-000000000001';

select public.set_git_continuity_release(true, revision, 'Stage routing decision fixture')
from public.get_git_continuity_release_state() where not enabled;

create function pg_temp.rid(slot integer) returns uuid language sql immutable as $$
  select ('58900000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;

-- Reference readers: the exact bodies these functions had before stage-scoped
-- routing. Session-scoped sessions must keep returning exactly these results.
create function pg_temp.legacy_effective(p_workspace_id uuid, p_factory_id uuid, p_session_id uuid)
returns jsonb language sql stable as $$
  select coalesce(override.routing_execution, admission.routing_execution, admission.routing_canary_baseline_execution)
  from public.session_factory_admission_inputs admission
  left join public.session_factory_routing_overrides override
    on (override.workspace_id, override.factory_id, override.session_id, override.activation_number) =
       (admission.workspace_id, admission.factory_id, admission.session_id, admission.activation_number)
  where (admission.workspace_id, admission.factory_id, admission.session_id) =
    (p_workspace_id, p_factory_id, p_session_id)
$$;
create function pg_temp.legacy_pinned(p_session public.sessions)
returns jsonb language plpgsql stable as $$
declare
  definition jsonb;
  routing jsonb;
  routed_agent jsonb;
begin
  if not p_session.execute_pinned_definition then return null; end if;
  select r.definition_json::jsonb into definition
  from public.factory_definition_revisions r
  where (r.workspace_id, r.id) = (p_session.workspace_id, p_session.factory_definition_revision_id);
  if not found
     or coalesce(definition->'schemaVersion' not in ('1'::jsonb, '2'::jsonb), true)
     or definition->>'kind' is distinct from 'serial'
     or definition->>'pipelineId' is distinct from p_session.pipeline_id::text then
    raise exception 'Pinned factory definition is unavailable.' using errcode = '55000';
  end if;
  if p_session.execution_purpose <> 'production' or not (definition ? 'modelRouting') then
    return definition;
  end if;
  routing := pg_temp.legacy_effective(p_session.workspace_id, p_session.factory_id, p_session.id);
  if routing is null then return definition; end if;
  select revision.definition_json::jsonb->'implementationAgent' into routed_agent
  from public.factory_definition_revisions revision
  where (revision.workspace_id, revision.factory_id, revision.id, revision.canonical_digest) =
    (p_session.workspace_id, p_session.factory_id, (routing#>>'{configuration,definitionRevisionId}')::uuid,
      routing->>'definitionDigest');
  if not found or (routed_agent - 'promptMd') is distinct from routing->'implementationAgent'
    or definition->>'credentialBindingId' is distinct from routing->>'credentialBindingId'
    or (definition ? 'executionGrant' and definition#>>'{implementationAgent,agentId}' is distinct from routed_agent->>'agentId')
    or (jsonb_array_length(definition#>'{mcpManifest,servers}') > 0 and (
      definition#>>'{mcpManifest,agentId}' is distinct from routed_agent->>'agentId'
      or definition#>>'{agent,provider}' is distinct from routing#>>'{configuration,harness}'
    )) then
    raise exception 'The pinned routing execution identity is unavailable.' using errcode = '42501';
  end if;
  return definition || jsonb_build_object(
    'agent', definition->'agent' || jsonb_build_object('provider', routing#>>'{configuration,harness}',
      'model', routing->>'modelName', 'effort', routing->'effort'),
    'sandboxProvider', routing->>'sandboxProvider', 'implementationAgent', routed_agent
  );
end;
$$;

-- Signatures -----------------------------------------------------------------------

select ok(to_regprocedure('internal.effective_factory_routing_execution(uuid,uuid,uuid,uuid)') is not null
  and (select count(*) from pg_proc where proname = 'effective_factory_routing_execution') = 1,
  'the effective routing reader has one four-argument form');
select ok(to_regprocedure('public.get_session_factory_routing_execution(uuid,uuid,uuid,uuid)') is not null
  and (select count(*) from pg_proc where proname = 'get_session_factory_routing_execution') = 1,
  'the routing RPC has one four-argument form and no overload');
select ok(to_regprocedure('internal.pinned_session_execution_definition(public.sessions)') is not null
  and to_regprocedure('internal.pinned_session_execution_definition(public.sessions,uuid)') is not null,
  'the pinned definition reader keeps its one-argument form and adds a stage form');
select ok(has_function_privilege('service_role', 'public.get_session_factory_routing_execution(uuid,uuid,uuid,uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.get_session_factory_routing_execution(uuid,uuid,uuid,uuid)', 'execute')
  and not has_function_privilege('anon', 'public.get_session_factory_routing_execution(uuid,uuid,uuid,uuid)', 'execute'),
  'the routing RPC keeps its service-only grants');
select ok(not has_function_privilege('authenticated', 'internal.session_stage_runtime(public.sessions,uuid)', 'execute')
  and not has_function_privilege('anon', 'internal.session_stage_runtime(public.sessions,uuid)', 'execute')
  and not has_function_privilege('authenticated', 'internal.effective_factory_routing_execution(uuid,uuid,uuid,uuid)', 'execute')
  and not has_function_privilege('authenticated', 'internal.pinned_session_execution_definition(public.sessions,uuid)', 'execute'),
  'internal stage readers are not exposed to browser roles');

-- Fixture --------------------------------------------------------------------------

insert into auth.users(id, email) values (pg_temp.rid(1), 'stage-routing-owner@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.rid(10), 'stage-routing-test', 'Stage routing decisions');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.rid(11), pg_temp.rid(10), pg_temp.rid(1), 'human', 'owner');
insert into public.pipelines(id, workspace_id, name, is_default) values (pg_temp.rid(20), pg_temp.rid(10), 'Pipeline', true);
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name) values
  (pg_temp.rid(21), pg_temp.rid(20), pg_temp.rid(10), 1, 'plan', 'Plan'),
  (pg_temp.rid(22), pg_temp.rid(20), pg_temp.rid(10), 2, 'build', 'Build'),
  (pg_temp.rid(23), pg_temp.rid(20), pg_temp.rid(10), 3, 'ship', 'Ship'),
  (pg_temp.rid(24), pg_temp.rid(20), pg_temp.rid(10), 4, 'review', 'Review');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type,
  target_name, permissions) values
  (pg_temp.rid(30), pg_temp.rid(10), 58900001, 'https://github.com/settings/installations/58900001', 5890,
   'Organization', 'fixture', '{"contents":"write","pull_requests":"write"}');
insert into public.github_repositories(id, workspace_id, github_installation_id, repo_id, name, full_name, private,
  html_url, default_branch) values
  (pg_temp.rid(31), pg_temp.rid(10), pg_temp.rid(30), 58900011, 'stage-routing', 'fixture/stage-routing', true,
   'https://github.com/fixture/stage-routing', 'main');
insert into public.user_codex_credentials(user_id, credential_type, encrypted_credential) values
  (pg_temp.rid(1), 'platform_api_key', 'stage-routing-owner-ciphertext');
insert into public.workspace_sandbox_settings(workspace_id, active_provider) values (pg_temp.rid(10), 'e2b')
  on conflict (workspace_id) do update set active_provider = excluded.active_provider;
insert into public.workspace_e2b_sandbox_connections(workspace_id, encrypted_api_key)
  values (pg_temp.rid(10), 'stage-routing-ciphertext');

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
      pg_temp.stage(21, 'plan'),
      pg_temp.stage(22, 'build', case when p_overrides then
        '{"provider":"claude-code","model":"claude-sonnet-4-5","effort":null}'::jsonb end),
      pg_temp.stage(23, 'ship', case when p_overrides then
        '{"provider":"codex","model":"gpt-5.5-mini","effort":"medium"}'::jsonb end),
      pg_temp.stage(24, 'review'))) || p_extra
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

-- Sessions are admitted on a plain definition. Routed receipts and the routed
-- definitions read below are fixture rows written as the table owner.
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
    pg_temp.rid(10), pg_temp.rid(11), p_title, 'Stage routing fixture', 'codex', 'gpt-5.5',
    session_github_repository_id => pg_temp.rid(31)) created
$$;
create temp table fixture_sessions(label text primary key, id uuid not null);
insert into fixture_sessions values
  ('routed', pg_temp.admit('Session-scoped routed')),
  ('plain', pg_temp.admit('Session-scoped unrouted')),
  ('stage', pg_temp.admit('Stage-scoped routed')),
  ('purge', pg_temp.admit('Stage-scoped purge'));
create function pg_temp.sid(p_label text) returns uuid language sql stable as $$
  select id from fixture_sessions where label = p_label
$$;

select is((select array_agg(distinct admission.routing_scope) from public.session_factory_admission_inputs admission
    join fixture_sessions s on s.id = admission.session_id),
  array['session'], 'existing admission writers record session scope by default');
select is((select array_agg(distinct (s.current_stage_id, s.execute_pinned_definition, s.execution_purpose)::text)
    from public.sessions s join fixture_sessions f using (id)),
  array[format('(%s,t,production)', pg_temp.rid(21))], 'fixture sessions execute their pinned definition from plan');

-- The routed target revision and two pinned definitions carrying a policy.
select pg_temp.add_revision(601, pg_temp.definition() || jsonb_build_object('implementationAgent', body))
from fixture_agent;
select pg_temp.add_revision(602, pg_temp.definition(true, jsonb_build_object(
  'modelRouting', '{"version":1,"taskClasses":[],"rules":[],"onUnmatched":{"kind":"escalate"}}'::jsonb,
  'implementationAgent', body))) from fixture_agent;
select pg_temp.add_revision(603, pg_temp.definition(false, jsonb_build_object(
  'modelRouting', '{"version":1,"taskClasses":[],"rules":[],"onUnmatched":{"kind":"escalate"}}'::jsonb,
  'implementationAgent', body))) from fixture_agent;

create function pg_temp.execution(p_model text, p_key text) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'configuration', jsonb_build_object('agentId', agent.body->'agentId', 'definitionRevisionId', pg_temp.rid(601),
      'harness', 'codex', 'modelKey', 'openai/' || p_model, 'workerRuntime', 'workerd'),
    'modelName', p_model, 'effort', 'low', 'sandboxProvider', 'e2b',
    'definitionDigest', revision.canonical_digest, 'implementationAgent', agent.body - 'promptMd',
    'benchmarkCandidateKey', p_key)
  from fixture_agent agent cross join public.factory_definition_revisions revision
  where revision.id = pg_temp.rid(601)
$$;
create function pg_temp.decision(p_execution jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('version', 1, 'mode', 'active', 'disposition', 'selected',
    'configuration', p_execution->'configuration', 'benchmarkCandidateKey', p_execution->'benchmarkCandidateKey')
$$;
create function pg_temp.shadow() returns jsonb language sql immutable as $$
  select '{"version":1,"mode":"shadow","disposition":"selected"}'::jsonb
$$;
create function pg_temp.as_revision(p_label text, p_slot integer) returns public.sessions language sql stable as $$
  select jsonb_populate_record(s, jsonb_build_object('factory_definition_revision_id', pg_temp.rid(p_slot)))
  from public.sessions s where s.id = pg_temp.sid(p_label)
$$;

-- Flush deferred checks so the owner can toggle the guard.
set constraints all immediate;
alter table public.session_factory_admission_inputs disable trigger guard_session_factory_admission_inputs;
update public.session_factory_admission_inputs
set routing_decision = pg_temp.decision(pg_temp.execution('gpt-5.5-routed', 'session-key')),
  routing_execution = pg_temp.execution('gpt-5.5-routed', 'session-key')
where session_id = pg_temp.sid('routed');
update public.session_factory_admission_inputs set routing_scope = 'stage'
where session_id in (pg_temp.sid('stage'), pg_temp.sid('purge'));
select throws_ok(format('update public.session_factory_admission_inputs set routing_scope = %L where session_id = %L',
    'global', pg_temp.sid('plain')), '23514', null, 'routing scope accepts only session or stage');
alter table public.session_factory_admission_inputs enable trigger guard_session_factory_admission_inputs;
set constraints all deferred;
select throws_ok(format('update public.session_factory_admission_inputs set routing_scope = %L where session_id = %L',
    'stage', pg_temp.sid('plain')), '23514', 'Session factory admission inputs are immutable.',
  'the admission immutability guard still covers routing scope');

-- A reviewed canary at the sessions' activation.
insert into public.factory_routing_activations(workspace_id, factory_id, activation_number, revision_id, draft_id,
  draft_digest, benchmark_evidence_draft_id, reviewed_by_member_id, reviewed_targets)
select workspace_id, factory_id, 1, pg_temp.rid(600), pg_temp.rid(800), repeat('c', 64), pg_temp.rid(800),
  pg_temp.rid(11), '[]'::jsonb from fixture_scope;
insert into public.factory_routing_canaries(id, workspace_id, factory_id, activation_number, baseline_activation_number,
  candidate_revision_id, baseline_revision_id, task_class_id, task_class_slug, candidate_bps)
select pg_temp.rid(700), workspace_id, factory_id, 1, 0, pg_temp.rid(601), pg_temp.rid(600), pg_temp.rid(701),
  'build', 5000 from fixture_scope;

insert into public.session_factory_stage_routing_decisions(session_id, stage_id, workspace_id, factory_id,
  activation_number, stage_position, stage_slug, decision, execution, canary_id, canary_arm, canary_eligible,
  canary_bucket, canary_baseline_execution)
select pg_temp.sid('stage'), pg_temp.rid(21), workspace_id, factory_id, 1, 1, 'plan',
  pg_temp.decision(pg_temp.execution('gpt-5.5-plan', 'plan-key')), pg_temp.execution('gpt-5.5-plan', 'plan-key'),
  null, null, null, null, null from fixture_scope
union all
select pg_temp.sid('stage'), pg_temp.rid(22), workspace_id, factory_id, 1, 2, 'build', pg_temp.shadow(), null,
  pg_temp.rid(700), 'baseline', true, 7000, pg_temp.execution('gpt-5.5-baseline', 'baseline-key') from fixture_scope
union all
select pg_temp.sid('purge'), pg_temp.rid(21), workspace_id, factory_id, 1, 1, 'plan',
  pg_temp.decision(pg_temp.execution('gpt-5.5-purge', 'purge-key')), pg_temp.execution('gpt-5.5-purge', 'purge-key'),
  null, null, null, null, null from fixture_scope;

create function pg_temp.effective(p_label text, p_stage uuid default null) returns jsonb language sql stable as $$
  select internal.effective_factory_routing_execution(pg_temp.rid(10), pg_temp.factory(), pg_temp.sid(p_label), p_stage)
$$;
create function pg_temp.rpc3(p_label text) returns jsonb language sql as $$
  select public.get_session_factory_routing_execution(p_workspace_id => pg_temp.rid(10),
    p_factory_id => pg_temp.factory(), p_session_id => pg_temp.sid(p_label))
$$;
create function pg_temp.rpc4(p_label text, p_stage uuid) returns jsonb language sql as $$
  select public.get_session_factory_routing_execution(p_workspace_id => pg_temp.rid(10),
    p_factory_id => pg_temp.factory(), p_session_id => pg_temp.sid(p_label), p_stage_id => p_stage)
$$;
create function pg_temp.legacy(p_label text) returns jsonb language sql stable as $$
  select pg_temp.legacy_effective(pg_temp.rid(10), pg_temp.factory(), pg_temp.sid(p_label))
$$;
create temp table probe_stages as
select stage from unnest(array[null, pg_temp.rid(21), pg_temp.rid(22), pg_temp.rid(24)]::uuid[]) stage;

-- Session-scope parity ---------------------------------------------------------------

create function pg_temp.assert_session_parity(p_phase text) returns setof text language plpgsql as $$
declare
  label text;
  slot integer;
begin
  foreach label in array array['routed', 'plain'] loop
    return next is((select array_agg(pg_temp.effective(label, stage) is not distinct from pg_temp.legacy(label))
        from probe_stages), array[true, true, true, true],
      format('%s %s: the four-argument reader matches the previous result for a null, current and other stage', p_phase, label));
    return next is((select array_agg(pg_temp.rpc4(label, stage) is not distinct from pg_temp.legacy(label))
        from probe_stages), array[true, true, true, true],
      format('%s %s: the RPC with a stage argument matches the previous result', p_phase, label));
    return next ok(pg_temp.rpc3(label) is not distinct from pg_temp.legacy(label),
      format('%s %s: a three-argument RPC call resolves and matches the previous result', p_phase, label));
    foreach slot in array array[600, 602, 603] loop
      return next is((select array_agg(internal.pinned_session_execution_definition(pg_temp.as_revision(label, slot), stage)
            is not distinct from pg_temp.legacy_pinned(pg_temp.as_revision(label, slot))) from probe_stages),
        array[true, true, true, true],
        format('%s %s: the stage pinned definition of revision %s matches the previous one-argument result', p_phase, label, slot));
      return next ok(internal.pinned_session_execution_definition(pg_temp.as_revision(label, slot))
          is not distinct from pg_temp.legacy_pinned(pg_temp.as_revision(label, slot)),
        format('%s %s: the one-argument pinned definition of revision %s is unchanged', p_phase, label, slot));
    end loop;
  end loop;
end;
$$;

select ok(pg_temp.legacy('routed') = pg_temp.execution('gpt-5.5-routed', 'session-key')
  and pg_temp.legacy('plain') is null, 'the parity fixture has one routed and one unrouted session');
select ok(pg_temp.legacy_pinned(pg_temp.as_revision('routed', 602))#>>'{agent,model}' = 'gpt-5.5-routed',
  'the parity fixture exercises the routed overlay');
select * from pg_temp.assert_session_parity('before override');

insert into public.session_factory_routing_overrides(session_id, workspace_id, factory_id, activation_number, rule_id,
  target, actor_member_id, reason, routing_execution)
select pg_temp.sid('routed'), workspace_id, factory_id, 1, pg_temp.rid(702), 'primary', pg_temp.rid(11),
  'Session-wide fixture override', pg_temp.execution('gpt-5.5-override', 'override-key') from fixture_scope;
select is(pg_temp.effective('routed', pg_temp.rid(24)), pg_temp.execution('gpt-5.5-override', 'override-key'),
  'a session-wide override still wins for every stage of a session-scoped admission');
select * from pg_temp.assert_session_parity('with override');

select is(internal.session_stage_runtime(pg_temp.as_revision('routed', 602), pg_temp.rid(22)),
  '{"source":"routing","provider":"codex","model":"gpt-5.5-override","effort":"low","workerRuntime":"workerd"}'::jsonb,
  'a session-scoped routed session reports its routed runtime');
select is(internal.session_stage_runtime(pg_temp.as_revision('plain', 600), null),
  '{"source":"definition","provider":"codex","model":"gpt-5.5","effort":"high"}'::jsonb,
  'an unrouted session reports the definition agent');
select is(internal.session_stage_runtime(pg_temp.as_revision('plain', 602), pg_temp.rid(22)),
  '{"source":"stage","provider":"claude-code","model":"claude-sonnet-4-5","effort":null}'::jsonb,
  'an unrouted session reports a stage runtime override');

-- Stage scope -------------------------------------------------------------------------

select is(pg_temp.effective('stage', pg_temp.rid(21)), pg_temp.execution('gpt-5.5-plan', 'plan-key'),
  'a routed stage returns its own execution');
select is(pg_temp.effective('stage'), pg_temp.execution('gpt-5.5-plan', 'plan-key'),
  'a null stage reads the session''s current stage');
select is(pg_temp.effective('stage', pg_temp.rid(22)), pg_temp.execution('gpt-5.5-baseline', 'baseline-key'),
  'a canary baseline stage falls back to its baseline execution');
select is(pg_temp.effective('stage', pg_temp.rid(23)), null::jsonb, 'a stage without a decision has no routed execution');
select ok(pg_temp.rpc3('stage') = pg_temp.execution('gpt-5.5-plan', 'plan-key')
  and pg_temp.rpc4('stage', pg_temp.rid(22)) = pg_temp.execution('gpt-5.5-baseline', 'baseline-key')
  and pg_temp.rpc4('stage', pg_temp.rid(24)) is null, 'the RPC reads stage decisions');

select is(internal.pinned_session_execution_definition(pg_temp.as_revision('stage', 602), pg_temp.rid(22)),
  (select jsonb_set(definition, '{stages,1}', (definition#>'{stages,1}') - 'agent') || jsonb_build_object(
      'agent', definition->'agent' || '{"provider":"codex","model":"gpt-5.5-baseline","effort":"low"}'::jsonb,
      'sandboxProvider', 'e2b', 'implementationAgent', agent.body)
    from (select pg_temp.definition(true, jsonb_build_object('modelRouting',
      '{"version":1,"taskClasses":[],"rules":[],"onUnmatched":{"kind":"escalate"}}'::jsonb,
      'implementationAgent', body)) as definition, body from fixture_agent) agent),
  'a routed stage overlays its execution and drops its own stage override');
select is(internal.factory_definition_stage_agent(
    internal.pinned_session_execution_definition(pg_temp.as_revision('stage', 602), pg_temp.rid(22)), pg_temp.rid(22)),
  '{"provider":"codex","model":"gpt-5.5-baseline","effort":"low"}'::jsonb,
  'the stage agent resolver returns the routed runtime ahead of the stage override');
select is(internal.pinned_session_execution_definition(pg_temp.as_revision('stage', 602), pg_temp.rid(23)),
  pg_temp.legacy_pinned(pg_temp.as_revision('plain', 602)),
  'an unrouted stage receives the pinned definition untouched');
select is(internal.pinned_session_execution_definition(pg_temp.as_revision('stage', 602)),
  internal.pinned_session_execution_definition(pg_temp.as_revision('stage', 602), pg_temp.rid(21)),
  'the one-argument form reads the current stage under stage scope');
select is(internal.pinned_session_execution_definition(pg_temp.as_revision('stage', 600), pg_temp.rid(21)),
  pg_temp.definition(), 'a definition without a policy is never routed');

select is(internal.session_stage_runtime(pg_temp.as_revision('stage', 602), pg_temp.rid(21)),
  '{"source":"routing","provider":"codex","model":"gpt-5.5-plan","effort":"low","workerRuntime":"workerd"}'::jsonb,
  'a routed stage reports the routed runtime');
select is(internal.session_stage_runtime(pg_temp.as_revision('stage', 602), pg_temp.rid(22)),
  '{"source":"routing","provider":"codex","model":"gpt-5.5-baseline","effort":"low","workerRuntime":"workerd"}'::jsonb,
  'a routed stage beats its stage runtime override');
select is(internal.session_stage_runtime(pg_temp.as_revision('stage', 602), pg_temp.rid(23)),
  '{"source":"stage","provider":"codex","model":"gpt-5.5-mini","effort":"medium"}'::jsonb,
  'an unrouted stage with an override reports the stage runtime');
select is(internal.session_stage_runtime(pg_temp.as_revision('stage', 602), pg_temp.rid(24)),
  '{"source":"definition","provider":"codex","model":"gpt-5.5","effort":"high"}'::jsonb,
  'an unrouted stage without an override reports the definition agent');
select is(internal.session_stage_runtime(pg_temp.as_revision('stage', 602), null),
  internal.session_stage_runtime(pg_temp.as_revision('stage', 602), pg_temp.rid(21)),
  'a null stage reports the current stage runtime');

insert into public.session_factory_routing_overrides(session_id, workspace_id, factory_id, activation_number, rule_id,
  target, actor_member_id, reason, routing_execution, stage_id)
select pg_temp.sid('stage'), workspace_id, factory_id, 1, pg_temp.rid(703), 'primary', pg_temp.rid(11),
  'Plan stage override', pg_temp.execution('gpt-5.5-plan-override', 'plan-override-key'), pg_temp.rid(21)
from fixture_scope
union all
select pg_temp.sid('purge'), workspace_id, factory_id, 1, pg_temp.rid(704), 'primary', pg_temp.rid(11),
  'Unrouted stage override', pg_temp.execution('gpt-5.5-ship-override', 'ship-override-key'), pg_temp.rid(23)
from fixture_scope;
select is(pg_temp.effective('stage', pg_temp.rid(21)), pg_temp.execution('gpt-5.5-plan-override', 'plan-override-key'),
  'an override for the same stage wins');
select is(pg_temp.effective('stage', pg_temp.rid(22)), pg_temp.execution('gpt-5.5-baseline', 'baseline-key'),
  'an override for another stage does not apply');
select is(pg_temp.effective('purge', pg_temp.rid(21)), pg_temp.execution('gpt-5.5-purge', 'purge-key'),
  'an override for an unrouted stage does not replace another stage decision');
select is(pg_temp.effective('purge', pg_temp.rid(23)), null::jsonb,
  'an override never routes a stage without a decision');

-- Table contract -----------------------------------------------------------------------

select throws_ok(format('update public.session_factory_stage_routing_decisions set stage_slug = %L where session_id = %L',
    'changed', pg_temp.sid('stage')), '23514', 'Factory stage routing decisions are immutable.',
  'stage routing decisions cannot be updated');
select throws_ok(format('delete from public.session_factory_stage_routing_decisions where session_id = %L',
    pg_temp.sid('stage')), '23514', 'Factory stage routing decisions are immutable.',
  'stage routing decisions cannot be deleted directly');

-- Each planted decision names its stage's real position and pinned slug, which
-- the decision table validates against the admission.
create function pg_temp.insert_decision(p_label text, p_stage integer, p_patch jsonb) returns void language sql as $$
  insert into public.session_factory_stage_routing_decisions
  select * from jsonb_populate_record(null::public.session_factory_stage_routing_decisions,
    jsonb_build_object('session_id', pg_temp.sid(p_label), 'stage_id', pg_temp.rid(p_stage),
      'workspace_id', pg_temp.rid(10), 'factory_id', pg_temp.factory(), 'activation_number', 1,
      'stage_position', p_stage - 20, 'stage_slug', (select stage->>'slug' from jsonb_array_elements(
        pg_temp.definition()->'stages') stage where stage->>'id' = pg_temp.rid(p_stage)::text),
      'decision', pg_temp.shadow(), 'created_at', clock_timestamp()) || p_patch)
$$;
select throws_ok($$select pg_temp.insert_decision('stage', 23, jsonb_build_object('decision',
    pg_temp.decision(pg_temp.execution('gpt-5.5-ship', 'ship-key')), 'execution', pg_temp.execution('gpt-5.5-ship', 'ship-key'),
    'canary_id', pg_temp.rid(700), 'canary_arm', 'candidate', 'canary_eligible', true, 'canary_bucket', 10))$$,
  '23505', null, 'a session has at most one canary-eligible stage');
select lives_ok($$select pg_temp.insert_decision('stage', 23, jsonb_build_object(
    'canary_id', pg_temp.rid(700), 'canary_arm', 'baseline', 'canary_eligible', false))$$,
  'an ineligible canary assignment can coexist with the eligible stage');
select is(pg_temp.effective('stage', pg_temp.rid(23)), null::jsonb,
  'an ineligible baseline without a baseline execution routes nothing');

select throws_ok(format('select pg_temp.insert_decision(%L, 24, %L)', 'stage', patch), '23514', null, description)
from (values
  ('{"stage_position":0}'::jsonb, 'stage position is 1-based'),
  ('{"stage_slug":" "}', 'stage slug cannot be blank'),
  ('{"decision":{"version":2,"mode":"shadow"}}', 'the decision keeps the admission receipt version'),
  ('{"decision":[]}', 'the decision is an object'),
  ('{"decision":{"version":1,"mode":"active","disposition":"selected"}}', 'an active decision requires its execution'),
  (jsonb_build_object('decision', pg_temp.shadow(), 'execution', pg_temp.execution('m', 'k')),
    'a shadow decision has no execution'),
  (jsonb_build_object('decision', pg_temp.decision(pg_temp.execution('m', 'k')),
    'execution', pg_temp.execution('m', 'other')), 'the execution matches the decision candidate'),
  ('{"canary_arm":"baseline","canary_eligible":false}', 'a canary assignment requires the canary'),
  (jsonb_build_object('canary_id', pg_temp.rid(700), 'canary_arm', 'baseline', 'canary_eligible', false,
    'canary_bucket', 5), 'an ineligible assignment has no bucket'),
  (jsonb_build_object('canary_id', pg_temp.rid(700), 'canary_arm', 'candidate', 'canary_eligible', false),
    'an ineligible assignment is a baseline'),
  (jsonb_build_object('canary_id', pg_temp.rid(700), 'canary_arm', 'baseline', 'canary_eligible', true,
    'canary_bucket', 10000), 'a canary bucket stays within 0..9999'),
  (jsonb_build_object('canary_id', pg_temp.rid(700), 'canary_arm', 'candidate', 'canary_eligible', true,
    'canary_bucket', 1), 'a candidate arm requires an execution'),
  (jsonb_build_object('canary_id', pg_temp.rid(700), 'canary_arm', 'baseline', 'canary_eligible', true,
    'canary_bucket', 1, 'canary_baseline_execution', '[]'::jsonb), 'a baseline execution is an object')
) invalid(patch, description);
-- A routed execution names its exact configuration and benchmark candidate, and
-- a decision names its stage by the admission's position and the pinned slug.
select throws_ok(format('select pg_temp.insert_decision(%L, 24, %L)', 'stage', patch), '23514', message, description)
from (values
  (jsonb_build_object('decision', pg_temp.decision(pg_temp.execution('m', 'k')) - 'configuration',
    'execution', pg_temp.execution('m', 'k') - 'configuration'), null::text,
    'a routed execution requires its configuration'),
  (jsonb_build_object('decision', pg_temp.decision(pg_temp.execution('m', 'k')) - 'benchmarkCandidateKey',
    'execution', pg_temp.execution('m', 'k') - 'benchmarkCandidateKey'), null,
    'a routed execution requires its benchmark candidate'),
  (jsonb_build_object('canary_id', pg_temp.rid(700), 'canary_arm', 'baseline', 'canary_eligible', true,
    'canary_bucket', 1, 'canary_baseline_execution', pg_temp.execution('m', 'k') - 'configuration'), null,
    'a canary baseline execution requires its configuration'),
  (jsonb_build_object('canary_id', pg_temp.rid(700), 'canary_arm', 'baseline', 'canary_eligible', true,
    'canary_bucket', 1, 'canary_baseline_execution', pg_temp.execution('m', ' ') - 'benchmarkCandidateKey'
      || '{"benchmarkCandidateKey":" "}'), null, 'a canary baseline execution requires a named candidate'),
  ('{"stage_position":3}'::jsonb,
    'A stage routing decision must name a selected stage of its stage-scoped admission by position and pinned slug.',
    'a decision position must be the stage''s position in the admission'),
  ('{"stage_position":5}'::jsonb,
    'A stage routing decision must name a selected stage of its stage-scoped admission by position and pinned slug.',
    'a decision position must be within the admission''s selected stages'),
  ('{"stage_slug":"plan"}'::jsonb,
    'A stage routing decision must name a selected stage of its stage-scoped admission by position and pinned slug.',
    'a decision slug must be the stage''s pinned slug'),
  ('{"stage_slug":"Review"}'::jsonb,
    'A stage routing decision must name a selected stage of its stage-scoped admission by position and pinned slug.',
    'a decision slug matches exactly')
) invalid(patch, message, description);
select throws_ok($$select pg_temp.insert_decision('plain', 24, '{}')$$, '23514',
  'A stage routing decision must name a selected stage of its stage-scoped admission by position and pinned slug.',
  'a session-scoped admission holds no stage decisions');
select throws_ok($$select pg_temp.insert_decision('stage', 24, '{"activation_number":2}')$$, '23503', null,
  'a decision belongs to the exact admission activation');
select throws_ok(format('select pg_temp.insert_decision(%L, 24, %L)', 'stage',
    jsonb_build_object('factory_id', gen_random_uuid())), '23503', null, 'a decision belongs to the session factory');
set constraints session_stage_routing_canary_scope_fk immediate;
select throws_ok(format('select pg_temp.insert_decision(%L, 24, %L)', 'stage', jsonb_build_object(
    'canary_id', pg_temp.rid(799), 'canary_arm', 'baseline', 'canary_eligible', false)), '23503', null,
  'a canary assignment references a canary of the same activation');
set constraints session_stage_routing_canary_scope_fk deferred;

select ok((select relrowsecurity from pg_class where oid = 'public.session_factory_stage_routing_decisions'::regclass),
  'stage routing decisions have row level security enabled');
select ok(has_table_privilege('service_role', 'public.session_factory_stage_routing_decisions', 'SELECT')
  and not has_table_privilege('service_role', 'public.session_factory_stage_routing_decisions', 'INSERT')
  and not has_table_privilege('service_role', 'public.session_factory_stage_routing_decisions', 'UPDATE')
  and not has_table_privilege('service_role', 'public.session_factory_stage_routing_decisions', 'DELETE')
  and not has_table_privilege('authenticated', 'public.session_factory_stage_routing_decisions', 'SELECT')
  and not has_table_privilege('anon', 'public.session_factory_stage_routing_decisions', 'SELECT'),
  'only the service role can read stage routing decisions');
set local role authenticated;
select throws_ok('select count(*) from public.session_factory_stage_routing_decisions', '42501', null,
  'an authenticated user cannot read stage routing decisions');
reset role;
select set_config('fixture.stage_session', pg_temp.sid('stage')::text, true),
  set_config('fixture.factory', pg_temp.factory()::text, true);
set local role service_role;
select is((select count(*) from public.session_factory_stage_routing_decisions
    where session_id = current_setting('fixture.stage_session')::uuid), 3::bigint,
  'the service role can read stage routing decisions');
select throws_ok(format('insert into public.session_factory_stage_routing_decisions(session_id, stage_id, workspace_id,
    factory_id, activation_number, stage_position, stage_slug, decision) values (%L, %L, %L, %L, 1, 4, %L, %L)',
    current_setting('fixture.stage_session'), '58900000-0000-4000-8000-000000000024',
    '58900000-0000-4000-8000-000000000010', current_setting('fixture.factory'), 'review',
    '{"version":1,"mode":"shadow","disposition":"selected"}'),
  '42501', null, 'the service role cannot write stage routing decisions');
reset role;

-- Attempt manifests ------------------------------------------------------------------------

alter table public.session_attempt_manifests disable trigger user;
create function pg_temp.manifest(p_label text, p_stage integer, p_route_session boolean, p_route_stage integer)
returns void language sql as $$
  insert into public.session_attempt_manifests(run_id, workspace_id, session_id, job_id, attempt_count, stage_id,
    definition_provenance, definition_skill_ids, definition_tool_ids, repository_id, repository_full_name,
    base_branch, initial_base_sha, input_sha, checkout_sha, prompt_sha256, prompt_utf8_bytes, renderer_version,
    predecessors, worker_runtime, run_type, model_provider, model_name, routing_decision_session_id,
    routing_decision_stage_id)
  select run.id, run.workspace_id, run.session_id, run.agent_job_id, 1, pg_temp.rid(p_stage), 'legacy', '{}', '{}',
    pg_temp.rid(31), 'fixture/stage-routing', 'main', repeat('a', 40), repeat('a', 40), repeat('a', 40),
    repeat('b', 64), 10, 1, '[]', 'workerd', 'code', 'codex', 'gpt-5.5',
    case when p_route_session then run.session_id end, pg_temp.rid(p_route_stage)
  from public.agent_runs run where run.session_id = pg_temp.sid(p_label)
$$;
select lives_ok($$select pg_temp.manifest('routed', 21, true, null)$$,
  'a session-scoped manifest keeps a null routing stage');
select lives_ok($$select pg_temp.manifest('plain', 21, false, null)$$, 'an unrouted manifest is unaffected');
select throws_ok($$select pg_temp.manifest('stage', 23, true, 24)$$, '23514', null,
  'a manifest routing stage must be the manifest stage');
select throws_ok($$select pg_temp.manifest('stage', 21, false, 21)$$, '23514', null,
  'a manifest routing stage requires the routing session');
select throws_ok($$select pg_temp.manifest('stage', 24, true, 24)$$, '23503', null,
  'a manifest routing stage must reference a stage decision');
select lives_ok($$select pg_temp.manifest('stage', 21, true, 21)$$,
  'a manifest can reference the stage decision it executed under');
alter table public.session_attempt_manifests enable trigger user;

-- Purge ----------------------------------------------------------------------------------

select lives_ok(format('delete from public.sessions where id = %L', pg_temp.sid('purge')),
  'deleting the owning session purges its stage routing decisions');
select is((select count(*) from public.session_factory_stage_routing_decisions where session_id = pg_temp.sid('purge')),
  0::bigint, 'no stage routing decision outlives its session');
select lives_ok(format('delete from public.workspaces where id = %L', pg_temp.rid(10)),
  'deleting the owning workspace purges stage routing decisions and manifests that reference them');
select is((select count(*) from public.session_factory_stage_routing_decisions where workspace_id = pg_temp.rid(10)),
  0::bigint, 'no stage routing decision outlives its workspace');

select * from finish();
rollback;
