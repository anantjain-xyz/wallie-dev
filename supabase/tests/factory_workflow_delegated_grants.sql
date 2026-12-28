begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
\set op651_fixture_namespace 64700000
\set op651_parallel_only true
\set op651_seed_only true
\ir fixtures/factory_workflow_branch.psql
\ir fixtures/factory_workflow_service_root.psql
\ir fixtures/factory_workflow_checkpoint_evidence.psql

create temp table delegated_root as
select fixture.scenario, scope.*, fields.*
from op651_scope scope
cross join (values ('narrow', 101), ('outside-parent-definition', 102), ('outside-parent-grant', 103))
  fixture(scenario, request_slot)
cross join lateral jsonb_to_record(pg_temp.op651_create_service_root(fixture.request_slot,
  'Grant narrowing root ' || fixture.scenario)) fields(
  "sessionId" uuid, "jobId" uuid, "runId" uuid
);
select public.set_git_continuity_release(true, revision, 'Delegated grant narrowing fixture')
from public.get_git_continuity_release_state() where not enabled;

create temp table root_checkpoint as
select root.*, pg_temp.adopt_source_checkpoint("sessionId", "jobId") as checkpoint_run_id from delegated_root root;

select is((select count(*) from scoped_child_grants child cross join op651_grant root_grant
  where child.id <> root_grant.id and
    (child.service_principal_id, child.github_repository_id, child.budget_payer_member_id, child.execution_policy_revision_id) =
    (root_grant.service_principal_id, root_grant.github_repository_id, root_grant.budget_payer_member_id, root_grant.execution_policy_revision_id)),
  3::bigint, 'all child profiles have separately approved grants under the same inherited authority');
select ok(resolved.id = profile.grant_id and resolved.version = profile.grant_version and binding.id = profile.binding_id,
  'the child profile independently resolves its live grant and credential: ' || profile.scenario)
from scoped_child_revisions profile
join scoped_child_grants child using (scenario)
cross join lateral internal.resolve_definition_execution_grant(profile.workspace_id, profile.factory_id, profile.body::jsonb,
  child.github_repository_id, child.execution_policy_revision_id) resolved
cross join lateral internal.lock_definition_credential_binding(profile.workspace_id, profile.factory_id, profile.body::jsonb,
  resolved.id, resolved.service_principal_id) binding;

select ok(child.read_context_repository_ids <@ root_grant.read_context_repository_ids and
  not (to_jsonb(child.read_context_repository_ids) <@ (parent.definition_json::jsonb->'readContextRepositoryIds')),
  'the effective-scope expansion is allowed by the raw root grant and excluded from its frozen definition')
from scoped_child_grants child cross join op651_grant root_grant
join public.factory_definition_revisions parent on parent.id = pg_temp.op651_id(43)
where child.scenario = 'outside-parent-definition';
select ok(not (child.read_context_repository_ids <@ root_grant.read_context_repository_ids),
  'the raw-grant expansion names a live same-factory read repository outside the root grant')
from scoped_child_grants child cross join op651_grant root_grant where child.scenario = 'outside-parent-grant';

create temp table route_graph as
select profile.scenario, jsonb_set(jsonb_build_object(
  'schemaVersion', 1, 'kind', 'graph', 'entryNodeId', 'route.choose',
  'nodes', jsonb_build_array(
    jsonb_build_object('id', 'route.choose', 'kind', 'route', 'agentPromptRevisionId', pg_temp.op651_id(91), 'grantId', approved.id),
    jsonb_build_object('id', 'agent.child', 'kind', 'agent', 'agentPromptRevisionId', pg_temp.op651_id(91), 'grantId', approved.id),
    jsonb_build_object('id', 'route.nested', 'kind', 'route', 'agentPromptRevisionId', pg_temp.op651_id(91), 'grantId', approved.id),
    jsonb_build_object('id', 'agent.nested', 'kind', 'agent', 'agentPromptRevisionId', pg_temp.op651_id(91), 'grantId', approved.id),
    jsonb_build_object('id', 'route.foreman', 'kind', 'route', 'agentPromptRevisionId', pg_temp.op651_id(91), 'grantId', approved.id),
    jsonb_build_object('id', 'policy.complete', 'kind', 'deterministic', 'operation', 'policy')
  ),
  'edges', '[
    {"id":"route.child","kind":"route","from":"route.choose","to":"agent.child"},
    {"id":"child.continue","kind":"next","from":"agent.child","to":"route.nested"},
    {"id":"route.grandchild","kind":"route","from":"route.nested","to":"agent.nested"},
    {"id":"grandchild.continue","kind":"next","from":"agent.nested","to":"route.foreman"},
    {"id":"foreman.complete","kind":"route","from":"route.foreman","to":"policy.complete"}
  ]'::jsonb,
  'grants', jsonb_build_array(jsonb_build_object('id', approved.id, 'version', approved.version)),
  'routePolicy', '{"maxNodeVisits":16,"maxLoopTraversals":0,"nodes":{
    "route.choose":{"minimumConfidence":0.7,"allowedDestinationIds":["agent.child"],"fallback":{"kind":"clarification"}},
    "route.nested":{"minimumConfidence":0.7,"allowedDestinationIds":["agent.nested"],"fallback":{"kind":"clarification"}},
    "route.foreman":{"minimumConfidence":0.7,"allowedDestinationIds":["policy.complete"],"fallback":{"kind":"clarification"}}
  }}'::jsonb,
  'delegationPolicy', jsonb_build_object('maxChildren', 2, 'maxConcurrentChildren', 2, 'maxAttempts', 4,
    'maxTotalTokens', 1000, 'maxTokensPerAttempt', 50, 'maxCostUsd', 2, 'maxCostUsdPerAttempt', 0.2,
    'targets', jsonb_build_object(
      'agent.child', jsonb_build_object('definitionRevisionId', definition.id, 'definitionDigest', definition.canonical_digest),
      'agent.nested', jsonb_build_object('definitionRevisionId', nested.id, 'definitionDigest', nested.canonical_digest)))
), '{routePolicy,nodes,route.foreman,foremanProfile}', jsonb_build_object(
  'definitionRevisionId', nested.id, 'definitionDigest', nested.canonical_digest))::text as body
from op651_grant approved
cross join scoped_child_revisions profile
join public.factory_definition_revisions definition on definition.id = profile.revision_id
join public.factory_definition_revisions nested on nested.id = pg_temp.op651_id(47);

create temp table root_owner as
select root.*, registered.graph_revision_id, started.*
from root_checkpoint root
join public.session_factory_admission_inputs pin on pin.session_id = root."sessionId"
join route_graph graph on graph.scenario = root.scenario
cross join lateral public.register_factory_workflow_graph_revision(
  pin.workspace_id, pin.factory_id, pin.definition_revision_id, pin.definition_digest,
  graph.body, encode(sha256(convert_to(graph.body, 'UTF8')), 'hex')) registered
cross join lateral public.start_factory_workflow_graph_execution(root."sessionId", root.workspace_id, root.factory_id,
  registered.graph_revision_id, root.checkpoint_run_id) started;
select is((select count(*) from root_owner where created and ownership_token is not null), 3::bigint,
  'all three roots enroll their graph and exact historical target profile');
update public.sessions session set archived_at = clock_timestamp(), phase_status = 'approved'
from root_owner root where session.id = root."sessionId";

create temp table selected_child as
select root.scenario, routed.* from root_owner root
cross join lateral public.admit_factory_workflow_route_decision(root."sessionId", root.workspace_id, root.factory_id,
  root.execution_generation, root.ownership_token, root.entry_occurrence_id,
  'Exact delegated profile selected.', 'agent.child', 0.9) routed;
select is((select count(*) from selected_child where created and resolution = 'selected' and target_occurrence_id is not null),
  3::bigint, 'the root route envelope admits the exact occurrence in each graph');

create function pg_temp.admit_scoped_child(p_scenario text)
returns table(child_session_id uuid, job_id uuid, run_id uuid, created boolean) language sql as $$
  select admitted.* from root_owner root join selected_child selected using (scenario)
  cross join lateral public.admit_factory_workflow_delegated_session(
    root."sessionId", root.workspace_id, root.factory_id, root.execution_generation, root.ownership_token,
    root."sessionId", selected.target_occurrence_id, root.checkpoint_run_id,
    'Grant narrowing child', 'Handle the exact accepted parent checkpoint.') admitted
  where root.scenario = p_scenario
$$;
create temp table admitted_child as select * from pg_temp.admit_scoped_child('narrow');
select ok((select admitted.created and
  (pin.definition_revision_id, pin.execution_grant_id, pin.execution_grant_version) =
  (profile.revision_id, profile.grant_id, profile.grant_version)
  and internal.pinned_session_execution_definition(child_session)->>'credentialBindingId' = profile.binding_id::text
  and pin.execution_grant_id <> parent_pin.execution_grant_id
  and cardinality(granted.read_context_repository_ids) = 0
  and input.source_checkpoint_run_id = root.checkpoint_run_id
  from admitted_child admitted
  join public.sessions child_session on child_session.id = admitted.child_session_id
  join public.session_factory_admission_inputs pin on pin.session_id = admitted.child_session_id
  join scoped_child_revisions profile on profile.revision_id = pin.definition_revision_id
  join scoped_child_grants granted on granted.id = pin.execution_grant_id
  join public.session_job_git_inputs input on input.job_id = admitted.job_id
  join root_owner root on root.scenario = profile.scenario
  join public.session_factory_admission_inputs parent_pin on parent_pin.session_id = root."sessionId"),
  'admission persists the narrower child grant and bound credential with the exact parent checkpoint');
select ok((select not replay.created and (replay.child_session_id, replay.job_id, replay.run_id) =
  (first.child_session_id, first.job_id, first.run_id)
  from pg_temp.admit_scoped_child('narrow') replay cross join admitted_child first),
  'narrower admission replay returns the same child, job and run');
select throws_ok($$select pg_temp.admit_scoped_child('outside-parent-definition')$$,
  '42501', 'The frozen child profile exceeds inherited execution authority.',
  'a live child grant cannot add context outside the accepted parent definition');
select throws_ok($$select pg_temp.admit_scoped_child('outside-parent-grant')$$,
  '42501', 'The frozen child profile exceeds inherited execution authority.',
  'a live child grant cannot add context outside the approved ancestor grant');
select is((select count(*) from internal.factory_workflow_delegations receipt
  join root_owner root on root."sessionId" = receipt.root_session_id), 1::bigint,
  'rejected expansion and duplicate admission persist no extra child receipts');
select is((select count(*) from internal.factory_workflow_attempt_reservations reservation
  join root_owner root on root."sessionId" = reservation.root_session_id), 1::bigint,
  'rejected expansion and duplicate admission reserve no extra child attempts');

update public.agent_jobs job set created_at = '1900-01-01T00:00:00Z', scheduled_at = null
from admitted_child child where job.id = child.job_id;
select is((select job.id from public.claim_next_agent_job(false, 1, 'node') job where job.attempt_count = 1),
  (select job_id from admitted_child), 'the intermediate child can claim with its live grant');
create temp table parent_checkpoint as
select child.child_session_id, pg_temp.adopt_source_checkpoint(child.child_session_id, child.job_id) as checkpoint_run_id
from admitted_child child;

-- The child has a genuine definition pin and an adopted exact scoped checkpoint.
create temp table child_graph as
select child.child_session_id, child.checkpoint_run_id, pin.workspace_id, pin.factory_id, recorded.graph_revision_id
from parent_checkpoint child
join public.session_factory_admission_inputs pin on pin.session_id = child.child_session_id
join route_graph graph on graph.scenario = 'narrow'
cross join lateral (
  select (graph.body::jsonb || jsonb_build_object(
    'grants', jsonb_build_array(jsonb_build_object('id', pin.execution_grant_id, 'version', pin.execution_grant_version)),
    'nodes', jsonb_agg(node || jsonb_build_object('grantId', pin.execution_grant_id) order by position)))::text as body
  from jsonb_array_elements(graph.body::jsonb->'nodes') with ordinality nodes(node, position)
) compiled
cross join lateral public.register_factory_workflow_graph_revision(pin.workspace_id, pin.factory_id,
  pin.definition_revision_id, pin.definition_digest, compiled.body,
  encode(sha256(convert_to(compiled.body, 'UTF8')), 'hex')) recorded;
select throws_ok($$select * from child_graph graph cross join lateral public.start_factory_workflow_graph_execution(
  graph.child_session_id, graph.workspace_id, graph.factory_id, graph.graph_revision_id, graph.checkpoint_run_id)$$,
  'PT409', 'A delegated child cannot start an independent workflow graph.',
  'a delegated child cannot create a separate root with its own attempt budget');
select ok((select public.read_factory_workflow_execution(child_session_id, workspace_id, factory_id) is null
  from child_graph), 'the declined enrollment creates no independent execution');

select is((select approved.id from public.approve_session_stage(owner.id, owner.workspace_id, owner.current_stage_id,
    owner.current_artifact_id, owner.current_artifact_version,
    pg_temp.op651_id(21), 'codex', 'gpt-5.5', 'code', owner.artifact_review_revision) approved),
  child.child_session_id, 'the reviewer accepts the intermediate checkpoint')
from parent_checkpoint child join public.sessions owner on owner.id = child.child_session_id;
create temp table nested_child as
select nested.*, root."sessionId" as root_session_id, parent.child_session_id as parent_session_id
from root_owner root join selected_child selected using (scenario) cross join parent_checkpoint parent
cross join lateral public.record_factory_workflow_delegated_result(root."sessionId", root.workspace_id,
  root.factory_id, root.execution_generation, root.ownership_token, selected.target_occurrence_id) result
cross join lateral public.admit_factory_workflow_next(root."sessionId", root.workspace_id, root.factory_id,
  root.execution_generation, root.ownership_token, selected.target_occurrence_id, 'child.continue', result.result_id) successor
cross join lateral public.admit_factory_workflow_route_decision(root."sessionId", root.workspace_id, root.factory_id,
  root.execution_generation, root.ownership_token, successor.target_occurrence_id,
  'Delegate the remaining work under the approved child checkpoint.', 'agent.nested', 0.9) routed
cross join lateral public.admit_factory_workflow_delegated_session(root."sessionId", root.workspace_id, root.factory_id,
  root.execution_generation, root.ownership_token, parent.child_session_id, routed.target_occurrence_id,
  parent.checkpoint_run_id, 'Nested child', 'Use the approved intermediate checkpoint.') nested
where root.scenario = 'narrow';
select ok((select child.created and marker.parent_session_id = child.parent_session_id
    and child_pin.execution_grant_id = nested.id and child_pin.execution_grant_id <> parent_pin.execution_grant_id
  from nested_child child
  join internal.factory_workflow_delegations marker on marker.child_session_id = child.child_session_id
  join public.session_factory_admission_inputs parent_pin on parent_pin.session_id = child.parent_session_id
  join public.session_factory_admission_inputs child_pin on child_pin.session_id = child.child_session_id
  join approved_grants nested on nested.scenario = 'nested'),
  'the nested child has the exact intermediate parent and an independently approved scoped grant');

update public.agent_jobs job set created_at = '1900-01-01T00:00:00Z', scheduled_at = null
from nested_child child where job.id = child.job_id;
select is((select job.id from public.claim_next_agent_job(false, 1, 'node') job where job.attempt_count = 1),
  (select job_id from nested_child), 'the worker claims the nested child while all three grants are live');

-- The failing start rolls back the grant change made by this probe so the
-- same exact child can finish its checkpoint for the foreman case below.
create function pg_temp.start_with_revoked_intermediate(p_job_id uuid)
returns uuid language plpgsql as $$
begin
  perform public.revoke_factory_execution_grant(workspace_id, factory_id, pg_temp.op651_id(1), id, version,
    'Withdraw the intermediate execution grant before start')
  from approved_grants where scenario = 'narrow';
  return public.start_session_job_attempt(p_job_id, 1, pg_temp.op651_id(32), 0,
    'codex', 'gpt-5.5', 'code', 'wallie/op651-nested-' || p_job_id);
end;
$$;
select throws_ok($$select pg_temp.start_with_revoked_intermediate(child.job_id) from nested_child child$$,
  '42501', 'Execution grant is unavailable or does not authorize these resources.',
  'an exact claimed grandchild cannot start after its intermediate parent grant is revoked');
select ok((select run.started_at is null and reservation.run_id is null
  from nested_child child join public.agent_runs run on run.id = child.run_id
  join internal.factory_workflow_attempt_reservations reservation
    on (reservation.root_session_id, reservation.job_id, reservation.attempt_count) =
      (child.root_session_id, child.job_id, 1)), 'the blocked grandchild consumes no started root-budget attempt');

create temp table nested_checkpoint as
select child.child_session_id, pg_temp.adopt_source_checkpoint(child.child_session_id, child.job_id) as checkpoint_run_id
from nested_child child;
select is((select approved.id from public.approve_session_stage(owner.id, owner.workspace_id, owner.current_stage_id,
    owner.current_artifact_id, owner.current_artifact_version,
    pg_temp.op651_id(21), 'codex', 'gpt-5.5', 'code', owner.artifact_review_revision) approved),
  child.child_session_id, 'the reviewer accepts the grandchild checkpoint')
from nested_checkpoint child join public.sessions owner on owner.id = child.child_session_id;

create temp table nested_foreman as
select root."sessionId" as root_session_id, root.workspace_id, root.factory_id,
  root.execution_generation, root.ownership_token, successor.target_occurrence_id, child.child_session_id,
  checkpoint.checkpoint_run_id
from root_owner root join nested_child child on child.root_session_id = root."sessionId"
join nested_checkpoint checkpoint on checkpoint.child_session_id = child.child_session_id
join internal.factory_workflow_delegations marker on marker.child_session_id = child.child_session_id
cross join lateral public.record_factory_workflow_delegated_result(root."sessionId", root.workspace_id, root.factory_id,
  root.execution_generation, root.ownership_token, marker.target_occurrence_id) result
cross join lateral public.admit_factory_workflow_next(root."sessionId", root.workspace_id, root.factory_id,
  root.execution_generation, root.ownership_token, marker.target_occurrence_id, 'grandchild.continue', result.result_id) successor;
create function pg_temp.begin_nested_foreman() returns jsonb language sql as $$
  select public.begin_factory_workflow_foreman_inference(
    route.root_session_id, route.workspace_id, route.factory_id, route.execution_generation,
    route.ownership_token, route.target_occurrence_id) from nested_foreman route
$$;
create temp table nested_ticket as select pg_temp.begin_nested_foreman() as ticket;
select ok((select ticket->>'status' = 'issued' and ticket->>'parentSessionId' = route.child_session_id::text
    and ticket->>'sourceCheckpointRunId' = route.checkpoint_run_id::text
  from nested_ticket cross join nested_foreman route),
  'a fresh foreman resolves the independently granted grandchild and its exact accepted checkpoint');
create temp table nested_outcome as
select jsonb_build_object('status', 'accepted', 'planJson', raw.plan,
  'planDigest', encode(sha256(convert_to(raw.plan, 'UTF8')), 'hex'),
  'usage', '{"inputTokens":12,"outputTokens":3,"costUsd":0.05}'::jsonb) as outcome
from (values ('{"version":1,"commands":[{"kind":"route","decision":{"kind":"choose","destinationNodeId":"policy.complete","confidence":0.9,"reason":"Finish."}}]}'))
  raw(plan);
select is((select public.settle_factory_workflow_foreman_inference(
    route.root_session_id, route.workspace_id, route.factory_id, route.execution_generation,
    route.ownership_token, route.target_occurrence_id, (ticket->>'issueId')::uuid, outcome)->>'status'
  from nested_foreman route cross join nested_ticket cross join nested_outcome),
  'accepted', 'the scoped foreman stores its plan before the intermediate grant is withdrawn');
select ok((public.revoke_factory_execution_grant(workspace_id, factory_id, pg_temp.op651_id(1), id, version,
  'Withdraw only the intermediate execution grant')).revoked_at is not null,
  'the manager withdraws only the intermediate grant')
from approved_grants where scenario = 'narrow';
select ok((select count(*) = 2 from public.factory_execution_grants current
  join approved_grants original on original.id = current.id
  where original.scenario in ('root', 'nested') and current.revoked_at is null),
  'the root and immediate foreman parent still have live grants');
select throws_ok($$select public.dispatch_factory_workflow_foreman_command(
  route.root_session_id, route.workspace_id, route.factory_id, route.execution_generation,
  route.ownership_token, route.target_occurrence_id, (ticket->>'foremanRunId')::uuid, 1)
  from nested_foreman route cross join nested_ticket$$,
  '42501', 'Execution grant is unavailable or does not authorize these resources.',
  'an intermediate revocation prevents the fresh foreman route command');
select ok((select public.read_factory_workflow_route_decision(
    route.root_session_id, route.workspace_id, route.factory_id, route.target_occurrence_id) is null
  from nested_foreman route), 'the fenced foreman does not produce a route decision');
select ok((select replay->>'status' = 'existing' and replay#>>'{run,status}' = 'accepted'
    and not (replay->'run' ?| array['issueId', 'encryptedCredential', 'ownershipToken'])
  from (select pg_temp.begin_nested_foreman() as replay) resumed),
  'the stored foreman run remains readable without a new permit after the intermediate fence');

select * from finish();
rollback;
