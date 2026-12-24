-- The first approval of a triage session freezes its accepted scope, so a rerun
-- could never be approved. Linear Rework must leave the approved session alone.
begin;
create extension if not exists pgtap with schema extensions;
select plan(13);

create function pg_temp.op649_scope_artifact(p_scope text, p_criterion text, p_criterion_md text default null)
returns text language sql immutable as $$
  select '<!-- wallie-accepted-scope: ' || rtrim(translate(encode(convert_to(format(
    '{"acceptanceCriteria":[%s],"evidenceReferences":["required:session/prompt"],"scope":%s,"version":1}',
    to_json(p_criterion)::text, to_json(p_scope)::text),
    'UTF8'), 'base64'), E'+/\n', '-_'), '=') || E' -->\n## Scope\n' || p_scope
    || E'\n\n## Acceptance criteria\n- ' || coalesce(p_criterion_md, p_criterion)
    || E'\n\n## Evidence\n- `required:session/prompt`'
$$;
set local request.jwt.claim.role = 'service_role';

create function pg_temp.spec_id(slot integer) returns uuid language sql immutable as $$
  select ('56600000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
set local request.jwt.claim.sub = '56600000-0000-4000-8000-000000000001';
insert into auth.users(id, email) values (pg_temp.spec_id(1), 'spec-owner@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.spec_id(2), 'specification-fixture', 'Specification fixture');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.spec_id(3), pg_temp.spec_id(2), pg_temp.spec_id(1), 'human', 'owner');
insert into public.pipelines(id, workspace_id, name, is_default) values (pg_temp.spec_id(10), pg_temp.spec_id(2), 'Custom delivery', true);
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md, anyone_can_approve) values
  (pg_temp.spec_id(11), pg_temp.spec_id(10), pg_temp.spec_id(2), 1, 'investigate', 'Investigate', 'Investigate', true),
  (pg_temp.spec_id(12), pg_temp.spec_id(10), pg_temp.spec_id(2), 2, 'ship', 'Ship', 'Ship', true);
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
values (pg_temp.spec_id(20), pg_temp.spec_id(2), 56600001, 'https://github.test/installations/56600001', 56600,
  'Organization', 'spec-fixture', '{"contents":"write","pull_requests":"write"}');
insert into public.github_repositories(id, workspace_id, github_installation_id, repo_id, name, full_name, private, html_url, default_branch)
values (pg_temp.spec_id(21), pg_temp.spec_id(2), pg_temp.spec_id(20), 566001,
  'specification', 'fixture/specification', true, 'https://github.test/fixture/specification', 'main');
insert into public.user_codex_credentials(user_id,credential_type,encrypted_credential)
values (pg_temp.spec_id(1),'platform_api_key','specification-fixture-ciphertext');
insert into public.workspace_sandbox_settings(workspace_id,active_provider) values (pg_temp.spec_id(2),'e2b')
on conflict (workspace_id) do update set active_provider=excluded.active_provider;
insert into public.workspace_e2b_sandbox_connections(workspace_id,encrypted_api_key)
values (pg_temp.spec_id(2),'specification-fixture-ciphertext');
insert into public.execution_policy_revisions(id, workspace_id, revision, requirements, created_by) values
  (pg_temp.spec_id(30), pg_temp.spec_id(2), 10,
    '{"version":1,"maxRepairAttempts":5,"maxExecutionMs":3600000,"maxTotalTokens":null,"maxCostUsd":null}', pg_temp.spec_id(1)),
  (pg_temp.spec_id(31), pg_temp.spec_id(2), 11,
    '{"version":1,"maxRepairAttempts":0,"maxExecutionMs":3600000,"maxTotalTokens":null,"maxCostUsd":null}', pg_temp.spec_id(1));

create function pg_temp.spec_factory() returns uuid language sql stable as $$
  select id from public.factories where workspace_id = pg_temp.spec_id(2) and is_default
$$;
create function pg_temp.spec_activate(activation bigint, named boolean, budget uuid, delivery uuid default null, single_stage boolean default false)
returns void language sql as $$
  with snapshot as (
    select jsonb_build_object('agentId',agent.id,'promptRevisionId',prompt.id,'promptMd',prompt.prompt_md,'promptSha256',prompt.prompt_sha256) contents
    from public.factory_agents agent join public.factory_agent_prompt_revisions prompt on prompt.agent_id=agent.id
    where agent.factory_id=pg_temp.spec_factory() and agent.is_default and prompt.revision_number=1
  ), definition as (
    select (jsonb_build_object('schemaVersion',1,'kind','serial','sandboxProvider','e2b',
      'pipelineId',pg_temp.spec_id(10),'repositoryId',pg_temp.spec_id(21),'executionPolicyRevisionId',budget,
      'deliveryPolicyRevisionId',delivery,'skillIds','[]'::jsonb,'toolIds','[]'::jsonb,
      'operatingRulesMd','','operatingRuleStageIds','[]'::jsonb,
      'agent',jsonb_build_object('provider','codex','model','gpt-5.5','effort',null,
        'concurrencyLimit',1,'stallTimeoutMs',900000,'maxRetries',3,'maxTurns',5),
      'stages',(select jsonb_agg(jsonb_build_object('id',stage.id,'slug',stage.slug,'name',stage.name,'description','',
        'promptTemplateMd',stage.prompt_template_md,'anyoneCanApprove',true,'previousStageIds','[]'::jsonb,
        'approverMemberIds','[]'::jsonb) order by stage.position) from public.pipeline_stages stage
        where stage.pipeline_id=pg_temp.spec_id(10) and (not single_stage or stage.position=1)))
      || case when named then jsonb_build_object('implementationAgent',snapshot.contents) else '{}'::jsonb end)::text bytes
    from snapshot
  ), revision as (
    insert into public.factory_definition_revisions(workspace_id,factory_id,schema_version,definition_json,canonical_digest,created_by)
    select pg_temp.spec_id(2),pg_temp.spec_factory(),1,bytes,encode(sha256(convert_to(bytes,'UTF8')),'hex'),pg_temp.spec_id(1)
      from definition returning *
  )
  insert into public.factory_definition_activations(workspace_id,factory_id,revision_id,activation_number,created_by)
  select workspace_id,factory_id,id,activation,created_by from revision;
$$;
select public.set_git_continuity_release(true, revision, 'accepted triage rework') from public.get_git_continuity_release_state() where not enabled;
select pg_temp.spec_activate(1, true, pg_temp.spec_id(30), single_stage=>true);
create function pg_temp.configure_op649_graph(p_edge_id text, p_expected_version bigint,
  p_operation text default 'policy', p_activation bigint default null)
returns table(graph_revision_id uuid, workflow_digest text, configuration_version bigint, created boolean) language sql as $$
  with active as (
    select pin.workspace_id, pin.factory_id, revision.id, revision.canonical_digest,
      revision.definition_json::jsonb#>>'{implementationAgent,promptRevisionId}' as prompt_revision_id
    from public.factory_definition_activations pin join public.factory_definition_revisions revision on revision.id = pin.revision_id
    where (pin.workspace_id, pin.factory_id) = (pg_temp.spec_id(2), pg_temp.spec_factory())
      and (p_activation is null or pin.activation_number = p_activation)
    order by pin.activation_number desc limit 1
  ), graph as (
    select active.*, jsonb_build_object(
      'schemaVersion',1,'kind','graph','entryNodeId','scope.approved',
      'nodes',jsonb_build_array(
        jsonb_build_object('id','scope.approved','kind','human-gate','anyoneCanApprove',true,'approverMemberIds','[]'::jsonb),
        jsonb_build_object('id','route.choose','kind','route','agentPromptRevisionId',active.prompt_revision_id),
        jsonb_build_object('id','policy.check','kind','deterministic','operation',p_operation)),
      'edges',jsonb_build_array(
        jsonb_build_object('id',p_edge_id,'kind','next','from','scope.approved','to','route.choose'),
        jsonb_build_object('id','route.policy','kind','route','from','route.choose','to','policy.check')),
      'grants','[]'::jsonb,
      'routePolicy','{"maxNodeVisits":12,"maxLoopTraversals":0,"nodes":{"route.choose":{
        "minimumConfidence":0.8,"allowedDestinationIds":["policy.check"],"fallback":{"kind":"clarification"}}}}'::jsonb
    )::text as body from active
  )
  select registered.graph_revision_id, bytes.digest, configured.*
  from graph cross join lateral (select encode(sha256(convert_to(graph.body,'UTF8')),'hex')) bytes(digest)
  cross join lateral public.register_factory_workflow_graph_revision(graph.workspace_id,graph.factory_id,
    graph.id,graph.canonical_digest,graph.body,bytes.digest) registered
  cross join lateral public.configure_factory_workflow_triage(graph.workspace_id,graph.factory_id,pg_temp.spec_id(1),
    graph.id,registered.graph_revision_id,bytes.digest,pg_temp.spec_id(11),p_expected_version) configured;
$$;
select * from pg_temp.configure_op649_graph('scope.continue', 0);
select public.save_factory_linear_stage_routing(pg_temp.spec_id(2),pg_temp.spec_factory(),pg_temp.spec_id(1),'investigate');
create temp table main_spec as
select created.* from (select definition.canonical_digest from public.factory_definition_activations activation
    join public.factory_definition_revisions definition on definition.id=activation.revision_id
    where activation.factory_id=pg_temp.spec_factory() order by activation.activation_number desc limit 1) active
  cross join lateral public.create_session_command_once(pg_temp.spec_id(2),pg_temp.spec_id(3),pg_temp.spec_id(101),repeat('a',64),
    active.canonical_digest,'Linear triage','Build the direct request.','codex','gpt-5.5','{}',
    session_linear_issue_id=>'SPEC-101', session_linear_issue_url=>'https://linear.app/fixture/issue/SPEC-101',
    selected_stage_ids=>array[pg_temp.spec_id(11)],target_factory_id=>pg_temp.spec_factory(),draft_specification=>true) created;
create temp table spec_targets(label text primary key, session_id uuid not null);
insert into spec_targets select 'main', session_id from main_spec;
create function pg_temp.spec_start(p_target text) returns uuid language plpgsql as $$
declare owner public.sessions; job public.agent_jobs; started uuid;
begin
  select session.* into strict owner from public.sessions session join spec_targets target on target.session_id=session.id
    where target.label=p_target;
  select * into strict job from public.agent_jobs where session_id=owner.id and status='queued';
  update public.agent_jobs set status='running',attempt_count=1,
    git_continuity_release_revision=(select revision from public.get_git_continuity_release_state()) where id=job.id;
  started:=public.start_session_job_attempt(job.id,1,owner.current_stage_id,owner.current_artifact_version,
    'codex','gpt-5.5','code','wallie/specification-' || job.id::text);
  if started is null or not exists(select 1 from public.pin_session_job_git_input(
    job.id,1,started,pg_temp.spec_id(21),'main',repeat('a',40))) then
    raise exception 'Specification fixture start did not pin exact source';
  end if;
  return started;
end;
$$;
create function pg_temp.spec_prepare(p_run uuid, p_markdown text, p_head text default repeat('a',40)) returns boolean language sql as $$
  select public.prepare_run_source_and_checkpoint_publication(run.id,pg_temp.spec_id(21),'main',repeat('a',40),p_head,
    '',case when p_head<>repeat('a',40) then encode(sha256('fixture'::bytea),'hex') else '' end,
    case when p_head<>repeat('a',40) then encode('fixture'::bytea,'base64') else '' end,session.current_artifact_version,p_markdown)
  from public.agent_runs run join public.sessions session on session.id=run.session_id where run.id=p_run;
$$;
create function pg_temp.spec_publish(p_run uuid, p_markdown text) returns boolean language plpgsql as $$
declare claim uuid;
begin
  if not pg_temp.spec_prepare(p_run,p_markdown) then return false; end if;
  claim:=public.claim_session_checkpoint_publication(p_run);
  return public.adopt_session_checkpoint_publication(p_run,claim);
end;
$$;
create function pg_temp.freeze_op649_context(p_run_id uuid) returns text language sql as $$
  select frozen.manifest_sha256 from public.agent_runs run
  cross join lateral (select 'Build the direct request.' as request) intent
  cross join lateral (select jsonb_build_object(
    'version', 1,
    'required', jsonb_build_array(jsonb_build_object('key','session/prompt',
      'utf8Bytes',octet_length(intent.request),'sha256',encode(sha256(convert_to(intent.request,'UTF8')),'hex'))),
    'documents', '[]'::jsonb,
    'conversation', '{"throughSequence":0,"olderOmitted":0,"messages":[]}'::jsonb,
    'budget', jsonb_build_object('maxUtf8Bytes',1024,'maxEstimatedTokens',1024,
      'usedUtf8Bytes',octet_length(intent.request),'estimatedTokens',octet_length(intent.request))
  )) payload(body)
  cross join lateral public.pin_factory_run_context(run.workspace_id, run.agent_job_id, run.id, run.attempt_count, payload.body) frozen
  where run.id = p_run_id;
$$;
create function pg_temp.approve_main() returns text language sql as $$
  select approved.phase_status::text from public.sessions session cross join lateral public.approve_session_stage(
    session.id,session.workspace_id,session.current_stage_id,session.current_artifact_id,session.current_artifact_version,
    pg_temp.spec_id(3),'codex','gpt-5.5','code',session.artifact_review_revision) approved
  where session.id=(select session_id from main_spec)
$$;
create temp table first_run as select pg_temp.spec_start('main') id;
select pg_temp.freeze_op649_context(id) from first_run;
select ok(pg_temp.spec_publish(id,pg_temp.op649_scope_artifact('Produce the CSV.','Include dates.')),'the triage run publishes') from first_run;

create function pg_temp.move_main(p_slot integer, p_status text) returns text language sql as $$
  select transition.outcome from public.sessions session join public.workspace_linear_routing routing using (workspace_id)
  cross join lateral public.apply_observed_linear_session_transition(session.workspace_id,jsonb_build_object(
    'sessionId',session.id,'linkedIssueId',session.linear_issue_id,'issueId',pg_temp.spec_id(901),
    'spanId',pg_temp.spec_id(910+p_slot),'startedAt',now()+p_slot*interval '1 minute','issueUpdatedAt',now()+p_slot*interval '1 minute',
    'stateId',pg_temp.spec_id(930+p_slot),'teamId',pg_temp.spec_id(904),'projectId',null),
    session.updated_at,routing.updated_at,p_status,false,'codex','gpt-5.5','code') transition
  where session.id=(select session_id from main_spec)
$$;
create function pg_temp.main_state() returns jsonb language sql as $$
  select jsonb_build_object('session',to_jsonb(session)-'updated_at',
    'jobs',(select jsonb_agg(jsonb_build_array(job.id,job.status) order by job.id) from public.agent_jobs job where job.session_id=session.id),
    'completions',(select count(*) from public.session_phase_completions completion where completion.session_id=session.id))
  from public.sessions session where session.id=(select session_id from main_spec)
$$;

savepoint before_acceptance;
select is(pg_temp.move_main(1,'Rework'),'routed','Rework before the scope is accepted still reruns the stage');
rollback to savepoint before_acceptance;

select is(pg_temp.approve_main(),'approved','the first triage approval accepts the scope');
select ok(exists(select 1 from internal.factory_workflow_accepted_scopes where session_id=(select session_id from main_spec)),
  'the accepted scope is recorded');
create temp table accepted as select pg_temp.main_state() state;
select is(pg_temp.move_main(1,'Rework'),'scope_accepted','Rework after acceptance is refused');
select is(pg_temp.main_state(),(select state from accepted),'the refusal keeps the approval, artifact, completions and jobs');
select is(pg_temp.move_main(1,'Rework'),'duplicate','the refused span is recorded and applies once');
select is(pg_temp.move_main(2,'In Progress'),'observed','a continue status is still only observed');
select is(pg_temp.move_main(3,'Rework'),'scope_accepted','a later Rework span is refused too');
select is(pg_temp.main_state(),(select state from accepted),'repeated moves leave the approved session unchanged');
-- The worker role may also call the transition without its observing wrapper.
select format('select outcome from public.apply_linear_session_transition(%L,%L,%L,%L,%L,%L,now()+interval ''210 seconds'',%L,now()+interval ''210 seconds'',''Rework'',''codex'',''gpt-5.5'',''code'')',
  session.id,session.workspace_id,session.linear_issue_id,session.updated_at,routing.updated_at,'direct-span','direct-state') as direct_call
from public.sessions session join public.workspace_linear_routing routing using (workspace_id)
where session.id=(select session_id from main_spec) \gset
savepoint direct_call;
set local role service_role;
select is(outcome,'scope_accepted','a direct service-role call is refused the same way') from (:direct_call) direct;
rollback to savepoint direct_call;

select is(pg_temp.move_main(4,'Canceled'),'archived','Canceled still archives the session');
select ok((select archived_at is not null from public.sessions where id=(select session_id from main_spec)),
  'the canceled session is archived');
select * from finish();
rollback;
