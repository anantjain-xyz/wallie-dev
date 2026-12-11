begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';
\ir fixtures/factory_improvement_publication.psql
\ir fixtures/stage_routing_lifecycle_legacy.psql

-- Keep the paired publication validation fixture separate from the routing comparison.
-- Measure the original primary, unchanged fallback and new primary as distinct axes.
with changed_primary as (
  select previous.*, jsonb_set(previous.definition_json::jsonb,'{stages,0,promptTemplateMd}',
    '"Review the change and record the acceptance checks."'::jsonb)::text as body
  from public.factory_definition_revisions previous where previous.id = pg_temp.live_id(161)
)
insert into public.factory_definition_revisions(id,workspace_id,factory_id,schema_version,definition_json,canonical_digest,created_by)
select pg_temp.live_id(163),workspace_id,factory_id,schema_version,body,encode(sha256(convert_to(body,'UTF8')),'hex'),created_by
from changed_primary;

select public.control_factory_benchmark_schedule(scope.workspace_id,scope.factory_id,scheduled.experiment_id,scope.owner_id,'pause')
from live_scope scope cross join publication_validation validation
cross join lateral unnest(array[(validation.receipt#>>'{targeted,experimentId}')::uuid,
  (validation.receipt#>>'{holdout,experimentId}')::uuid]) scheduled(experiment_id);
update public.agent_jobs job set scheduled_at = clock_timestamp() + interval '1 hour'
from live_scope scope where job.status = 'queued' and job.workspace_id <> scope.workspace_id;

create temp table improvement_routing_comparison as
select args.workspace_id,args.factory_id,args.owner_id,args.scorer_id,args.targeted_suite_id,args.execution,
  pg_temp.live_id(374) as experiment_id,
  public.freeze_factory_benchmark_experiment_axes_with_evaluation(args.workspace_id,args.factory_id,args.owner_id,
    pg_temp.live_id(374),args.targeted_suite_id,args.policy_id,axes.candidates,1,211,120000,
    jsonb_build_object('scorerRevisionIds',jsonb_build_array(args.scorer_id),'budgetLimitUsd',20)) as receipt
from validation_arguments args
cross join lateral (
  select jsonb_agg(jsonb_build_object('definitionRevisionId',pg_temp.live_id(slot),
    'qualificationId',pg_temp.live_id(51),'workerRuntime','workerd') order by position) as candidates
  from unnest(array[161,162,163]) with ordinality revision(slot,position)
) axes;
select public.configure_factory_benchmark_live_schedule(workspace_id,factory_id,experiment_id,owner_id,
  (execution->>'inferenceConnectionRevision')::uuid,0.20,0.10,20,1,6)
from improvement_routing_comparison;
select pg_temp.frontier_execute(p_latency_floor_ms => 2000) from generate_series(1,6);
select is(public.reconcile_factory_benchmark_evaluations(100),6,'every routing axis produces its own exact measured trials');
select pg_temp.frontier_score();

insert into public.user_codex_credentials(user_id,credential_type,encrypted_credential)
values (pg_temp.live_id(1),'platform_api_key','synthetic-improvement-routing-key');

create function pg_temp.improvement_routing_configuration(p_position integer) returns jsonb language sql as $$
  select jsonb_build_object('agentId',pg_temp.live_id(47),'definitionRevisionId',axis.definition_revision_id,
    'experimentId',axis.experiment_id,'qualificationId',axis.qualification_id,'scorerRevisionId',comparison.scorer_id,
    'modelKey',axis.canonical_model_key,'harness',axis.harness,'workerRuntime',axis.worker_runtime)
  from public.factory_benchmark_experiment_candidates axis
  join improvement_routing_comparison comparison using (workspace_id,factory_id,experiment_id)
  where axis.comparison_position = p_position
$$;

select ok((pg_temp.improvement_routing_configuration(3)->>'definitionRevisionId')::uuid = pg_temp.live_id(163)
  and pg_temp.improvement_routing_configuration(3)->>'definitionRevisionId'
    <> pg_temp.improvement_routing_configuration(2)->>'definitionRevisionId',
  'the changed primary and unchanged fallback have distinct execution identities');

create temp table candidate_routing_draft as
with factory_scope as (
  select scope.*, revision.definition_json::jsonb || jsonb_build_object('modelRouting',jsonb_build_object(
    'version',1,'taskClasses',jsonb_build_array(jsonb_build_object(
      'id',pg_temp.live_id(201),'slug','review','name','Review')),
    'rules',jsonb_build_array(jsonb_build_object('id',pg_temp.live_id(202),'taskClassId',pg_temp.live_id(201),
      'configuration',pg_temp.improvement_routing_configuration(1),
      'constraints','{"qualityFloorBps":8000,"maxMeanCostUsd":1,"maxLatencyMs":120000,"minResolvedTrials":2,"minConfidenceBps":null}'::jsonb,
      'onUnavailable',jsonb_build_object('kind','fallback','configuration',pg_temp.improvement_routing_configuration(2)))),
    'onUnmatched','{"kind":"escalate"}'::jsonb)) as body
  from live_scope scope join public.factory_definition_revisions revision on revision.id = pg_temp.live_id(161)
)
select saved.*
from factory_scope scope
join improvement_routing_comparison comparison using (workspace_id,factory_id)
join public.factory_benchmark_experiment_candidates axis using (workspace_id,factory_id,experiment_id)
cross join lateral public.save_factory_routing_draft(scope.workspace_id,scope.factory_id,scope.owner_id,2,
  scope.body::text,encode(sha256(convert_to(scope.body::text,'UTF8')),'hex'),'{"newStageIds":[]}',
  axis.experiment_id,axis.candidate_key,comparison.targeted_suite_id,comparison.scorer_id,pg_temp.live_id(202),
  pg_temp.live_id(375),repeat('b',64),null) saved
where axis.comparison_position = 1;

insert into public.sandbox_capability_checks(workspace_id,github_repository_id,agent_provider,agent_model,
  sandbox_provider,sandbox_id,sandbox_connection_revision,sandbox_vercel_team_id,sandbox_vercel_project_id,status,
  capabilities,factory_definition_digest)
select capability.workspace_id,capability.github_repository_id,capability.agent_provider,capability.agent_model,
  capability.sandbox_provider,capability.sandbox_id,capability.sandbox_connection_revision,capability.sandbox_vercel_team_id,
  capability.sandbox_vercel_project_id,capability.status,capability.capabilities,draft.canonical_digest
from public.sandbox_capability_checks capability cross join candidate_routing_draft draft
where capability.id = pg_temp.live_id(51);
insert into public.factory_definition_smoke_tests(workspace_id,factory_id,target_kind,target_id,definition_digest,
  base_activation_number,sandbox_connection_revision,created_by,lease_expires_at,finished_at,status,evidence)
select draft.workspace_id,draft.factory_id,'draft',draft.id,draft.canonical_digest,2,pg_temp.live_id(50),
  draft.created_by,clock_timestamp()+interval '5 minutes',clock_timestamp(),'passed','{"runtimeProfile":"vercel"}'
from candidate_routing_draft draft;
create temp table prior_routing_activation as
select pg_temp.stage_routing_parity('activate reviewed routing', format(
  'select public.activate_reviewed_factory_routing(%L,%L,%L,2,%L,array[''vercel''],array[''agentCli''])',
  workspace_id,factory_id,created_by,id), array['activationId','revisionId','createdAt']) as receipt
from candidate_routing_draft;

select public.set_git_continuity_release(true,revision,'Reviewed improvement routing fixture')
from public.get_git_continuity_release_state() where not enabled;
insert into internal.workspace_issue_counters as counters(workspace_id,last_issue_number)
select session.workspace_id,max(session.number) from public.sessions session
join live_scope scope on scope.workspace_id = session.workspace_id group by session.workspace_id
on conflict(workspace_id) do update set last_issue_number = greatest(counters.last_issue_number,excluded.last_issue_number);

create function pg_temp.admit_improvement_routing(p_title text) returns uuid language sql as $$
  select accepted.session_id from live_scope scope
  cross join lateral public.create_session_with_first_job(scope.workspace_id,pg_temp.live_id(21),p_title,
    'Handle the pinned review task.','codex','gpt-4.1-2025-04-14',
    session_github_repository_id=>pg_temp.live_id(42),selected_pipeline_id=>pg_temp.live_id(40),
    selected_stage_ids=>array[pg_temp.live_id(41)]) accepted
$$;
create temp table admitted_before_improvement as
select pg_temp.admit_improvement_routing('Before reviewed improvement') as id;

-- The adoption CAS is tested separately. This fixture supplies its frozen
-- publication/definition records to exercise the real routing hook.
insert into internal.factory_improvement_publications(id,workspace_id,factory_id,proposal_id,proposal_revision_id,
  validation_id,author_member_id,target,base,candidate,cohort,comparisons)
select pg_temp.live_id(376),scope.workspace_id,scope.factory_id,pg_temp.live_id(300),pg_temp.live_id(312),
  (validation.receipt->>'id')::uuid,pg_temp.live_id(21),'{}','{}','{}','{}','{}'
from live_scope scope cross join publication_validation validation;

create function pg_temp.record_improvement_routing(p_replace_primary boolean,p_baseline bigint default 3)
returns uuid language plpgsql as $$
declare
  prior public.factory_definition_revisions;
  candidate public.factory_definition_revisions;
  adoption internal.factory_improvement_adoptions;
  body jsonb;
  edits jsonb;
begin
  select revision.* into strict prior from public.factory_definition_revisions revision
  join public.factory_definition_activations activation
    on (revision.workspace_id,revision.factory_id,revision.id) =
      (activation.workspace_id,activation.factory_id,activation.revision_id)
  join live_scope scope on (activation.workspace_id,activation.factory_id) = (scope.workspace_id,scope.factory_id)
  where activation.activation_number = p_baseline;
  body := jsonb_set(prior.definition_json::jsonb,'{stages,0,promptTemplateMd}',
    '"Review the task against its acceptance criteria."',true);
  edits := jsonb_build_array(jsonb_build_object('kind','stage_prompt','stageId',pg_temp.live_id(41),
    'expectedPromptSha256',encode(sha256(convert_to(prior.definition_json::jsonb#>>'{stages,0,promptTemplateMd}','UTF8')),'hex'),
    'promptTemplateMd',body#>>'{stages,0,promptTemplateMd}'));
  if p_replace_primary then
    body := jsonb_set(body,'{modelRouting,rules,0,configuration}',pg_temp.improvement_routing_configuration(3) - 'scorerRevisionId');
    edits := edits || jsonb_build_array(jsonb_build_object('kind','routing_target','ruleId',pg_temp.live_id(202),
      'from',prior.definition_json::jsonb#>'{modelRouting,rules,0,configuration}',
      'to',body#>'{modelRouting,rules,0,configuration}'));
  end if;
  insert into public.factory_definition_revisions(workspace_id,factory_id,schema_version,definition_json,canonical_digest,created_by)
  values(prior.workspace_id,prior.factory_id,1,body::text,encode(sha256(convert_to(body::text,'UTF8')),'hex'),prior.created_by)
  returning * into candidate;
  insert into public.factory_definition_activations(workspace_id,factory_id,revision_id,activation_number,created_by)
  values(prior.workspace_id,prior.factory_id,candidate.id,p_baseline+1,prior.created_by);
  insert into internal.factory_improvement_adoptions(workspace_id,factory_id,proposal_id,proposal_revision_id,
    publication_id,validation_id,actor_member_id,baseline_activation_number,baseline_revision_id,baseline_digest,
    activation_number,adopted_revision_id,adopted_digest,review,comparisons)
  select prior.workspace_id,prior.factory_id,pg_temp.live_id(300),pg_temp.live_id(312),pg_temp.live_id(376),
    (validation.receipt->>'id')::uuid,pg_temp.live_id(21),p_baseline,prior.id,prior.canonical_digest,
    p_baseline+1,candidate.id,candidate.canonical_digest,'{}','{}' from publication_validation validation returning * into adoption;
  perform pg_temp.stage_routing_parity('record improvement routing', format(
    'select to_jsonb(internal.record_factory_improvement_routing(%L::internal.factory_improvement_adoptions,%L,%L::jsonb,%L::jsonb,%L::jsonb)::text)',
    adoption,prior.created_by,prior.definition_json,body,edits));
  return adoption.id;
end;
$$;

savepoint before_improvement_canary;
insert into public.factory_routing_canaries(workspace_id,factory_id,activation_number,baseline_activation_number,
  candidate_revision_id,baseline_revision_id,task_class_id,task_class_slug,candidate_bps)
select head.workspace_id,head.factory_id,3,2,head.revision_id,prior.revision_id,
  pg_temp.live_id(201),'review',500
from public.factory_definition_activations head join public.factory_definition_activations prior
  on (head.workspace_id,head.factory_id) = (prior.workspace_id,prior.factory_id)
where head.workspace_id = pg_temp.live_id(11) and head.activation_number = 3 and prior.activation_number = 2;
create function pg_temp.improvement_routing_error() returns text language plpgsql as $$
begin
  perform pg_temp.record_improvement_routing(false);
  return '00000';
exception when others then return sqlstate;
end;
$$;
select pg_temp.improvement_routing_error() as canary_sqlstate \gset
select mismatches::text as canary_parity, calls as canary_parity_calls from pg_temp.stage_routing_parity_report() \gset
rollback to savepoint before_improvement_canary;
release savepoint before_improvement_canary;
select is(:'canary_sqlstate'::text,'PT409','an unrelated improvement cannot promote an active routing canary');

create function pg_temp.save_routing_fixture_draft(p_head bigint,p_position integer,p_request uuid,p_request_digest text)
returns public.factory_definition_drafts language sql as $$
  select public.save_factory_routing_draft(scope.workspace_id,scope.factory_id,scope.owner_id,p_head,
    definition.body,encode(sha256(convert_to(definition.body,'UTF8')),'hex'),'{"newStageIds":[]}',
    axis.experiment_id,axis.candidate_key,comparison.targeted_suite_id,comparison.scorer_id,pg_temp.live_id(202),
    p_request,p_request_digest,null)
  from live_scope scope
  join improvement_routing_comparison comparison using (workspace_id,factory_id)
  join public.factory_benchmark_experiment_candidates axis using (workspace_id,factory_id,experiment_id)
  join public.factory_definition_activations head using (workspace_id,factory_id)
  join public.factory_definition_revisions revision on (head.workspace_id,head.factory_id,head.revision_id) =
    (revision.workspace_id,revision.factory_id,revision.id)
  cross join lateral (
    select jsonb_set(revision.definition_json::jsonb,'{modelRouting,rules,0,configuration}',
      pg_temp.improvement_routing_configuration(p_position))::text as body
  ) definition
  where axis.comparison_position = p_position and head.activation_number = p_head
$$;

create function pg_temp.add_routing_fixture_capability(p_digest text) returns void language sql as $$
  insert into public.sandbox_capability_checks(workspace_id,github_repository_id,agent_provider,agent_model,
    sandbox_provider,sandbox_id,sandbox_connection_revision,sandbox_vercel_team_id,sandbox_vercel_project_id,status,
    capabilities,factory_definition_digest)
  select capability.workspace_id,capability.github_repository_id,capability.agent_provider,capability.agent_model,
    capability.sandbox_provider,capability.sandbox_id,capability.sandbox_connection_revision,capability.sandbox_vercel_team_id,
    capability.sandbox_vercel_project_id,capability.status,capability.capabilities,p_digest
  from public.sandbox_capability_checks capability where capability.id = pg_temp.live_id(51)
$$;

create function pg_temp.pass_restore_smoke(p_expected bigint,p_kind text,p_id uuid,p_digest text)
returns boolean language sql as $$
  select public.finish_factory_definition_smoke_test(scope.workspace_id,test.id,'passed',
    jsonb_build_object('runtimeProfile','vercel','stageCount',1,'completedStageCount',1,
      'stages',jsonb_build_array(jsonb_build_object('stageId',pg_temp.live_id(41),'promptDigest',repeat('a',64)))),
    null)
  from live_scope scope
  cross join lateral public.start_factory_definition_smoke_test(scope.workspace_id,scope.factory_id,scope.owner_id,
    p_expected,p_kind,p_id,p_digest,array['vercel'],array['agentCli']) test
$$;

savepoint before_unchanged_improvement;
-- Restore activation 3 through an intervening routing-only head. Activations 3 and 5
-- really select the same reviewed definition, but only activation 5 precedes the adoption.
create temp table prompt_baseline as
select revision.* from public.factory_definition_revisions revision
join prior_routing_activation reviewed on revision.id::text = reviewed.receipt->>'revisionId';
create temp table intervening_routing_draft as
select * from pg_temp.save_routing_fixture_draft(3,3,pg_temp.live_id(378),repeat('d',64));
select pg_temp.add_routing_fixture_capability(canonical_digest) from intervening_routing_draft;
select pg_temp.pass_restore_smoke(3,'draft',id,canonical_digest) from intervening_routing_draft;
select pg_temp.stage_routing_parity('activate reviewed routing', format(
  'select public.activate_reviewed_factory_routing(%L,%L,%L,3,%L,array[''vercel''],array[''agentCli''])',
  workspace_id,factory_id,created_by,id), array['activationId','revisionId','createdAt']) from intervening_routing_draft;
select pg_temp.pass_restore_smoke(4,'revision',id,canonical_digest) from prompt_baseline;
select pg_temp.stage_routing_parity('restore prior routing', format(
  'select to_jsonb(public.rollback_factory_routing_activation(%L,%L,%L,4,3,%L,array[''vercel''],array[''agentCli'']))',
  scope.workspace_id,scope.factory_id,scope.owner_id,baseline.id), array['id','created_at'])
from live_scope scope cross join prompt_baseline baseline;
select pg_temp.record_improvement_routing(false,5) as carried_adoption \gset

select (adopted.source_improvement_adoption_id::text = :'carried_adoption'
  and (adopted.draft_id,adopted.benchmark_evidence_draft_id) is not distinct from (null::uuid,null::uuid)
  and adopted.reviewed_targets = prior.reviewed_targets) as preserved_targets
from public.factory_routing_activations adopted join public.factory_routing_activations prior
  on (adopted.workspace_id,adopted.factory_id) = (prior.workspace_id,prior.factory_id)
where adopted.workspace_id = pg_temp.live_id(11) and adopted.activation_number = 6 and prior.activation_number = 5 \gset

create temp table prompt_adoption_session as
select pg_temp.admit_improvement_routing('Admitted while the prompt improvement is active') as id;
create temp table prompt_adoption_pin as
select to_jsonb(input) as receipt from public.session_factory_admission_inputs input
join prompt_adoption_session admitted on admitted.id = input.session_id;

create function pg_temp.restore_prompt_baseline(p_target bigint) returns public.factory_definition_activations language sql as $$
  select jsonb_populate_record(null::public.factory_definition_activations,
    pg_temp.stage_routing_parity('restore prior routing', format(
      'select to_jsonb(public.rollback_factory_routing_activation(%L,%L,%L,6,%s,%L,array[''vercel''],array[''agentCli'']))',
      scope.workspace_id,scope.factory_id,scope.owner_id,p_target,baseline.id), array['id','created_at']))
  from live_scope scope cross join prompt_baseline baseline
$$;
create function pg_temp.prompt_restore_error(p_target bigint) returns text language plpgsql as $$
begin
  perform pg_temp.restore_prompt_baseline(p_target);
  raise exception 'The rollback unexpectedly succeeded.';
exception when others then return sqlstate || ' ' || sqlerrm;
end;
$$;
select pg_temp.prompt_restore_error(3) as older_prompt_error \gset
select pg_temp.prompt_restore_error(5) as missing_prompt_smoke_error \gset
select pg_temp.pass_restore_smoke(6,'revision',id,canonical_digest) as prompt_smoke_passed
from prompt_baseline \gset
create temp table restored_prompt_baseline as select restored.* from pg_temp.restore_prompt_baseline(5) restored;
select (restored.activation_number = 7 and restored.previous_activation_number = 6
  and restored.revision_id = baseline.id and receipt.target_activation_number = 5 and receipt.restored_mode = 'reviewed'
  and review.draft_id = prior.draft_id and review.benchmark_evidence_draft_id = prior.benchmark_evidence_draft_id
  and review.reviewed_targets = prior.reviewed_targets and review.source_improvement_adoption_id is null) as restored_prompt_provenance
  from restored_prompt_baseline restored
  join public.factory_routing_rollbacks receipt using (workspace_id,factory_id,activation_number)
  join public.factory_routing_activations review using (workspace_id,factory_id,activation_number)
  join public.factory_routing_activations prior using (workspace_id,factory_id)
  cross join prompt_baseline baseline where prior.activation_number = 5 \gset
select to_jsonb(input) = pin.receipt as retained_prompt_pin from public.session_factory_admission_inputs input
join prompt_adoption_session admitted on admitted.id = input.session_id
cross join prompt_adoption_pin pin \gset
create temp table after_prompt_restore as select pg_temp.admit_improvement_routing('Admitted after prompt restore') as id;
select (input.activation_number = 7 and input.definition_revision_id = baseline.id
  and input.definition_digest = baseline.canonical_digest and input.routing_decision->>'mode' = 'active'
  and input.routing_execution->'configuration' = pg_temp.improvement_routing_configuration(1)) as restored_prompt_admission
  from public.session_factory_admission_inputs input join after_prompt_restore admitted on admitted.id = input.session_id
  cross join prompt_baseline baseline \gset

select mismatches::text as unchanged_parity, calls as unchanged_parity_calls from pg_temp.stage_routing_parity_report() \gset
rollback to savepoint before_unchanged_improvement;
release savepoint before_unchanged_improvement;
select is(:'canary_parity'::jsonb, '[]'::jsonb, 'version 1 parity inside the canary probe');
select is(:'unchanged_parity'::jsonb, '[]'::jsonb, 'version 1 parity inside the unchanged-routing adoption');
select ok(:'unchanged_parity_calls'::bigint > :'canary_parity_calls'::bigint,
  'the unchanged-routing adoption wraps its activation, rollback and adoption calls');
select ok(:'preserved_targets'::boolean,'a prompt edit preserves exact reviewed targets and records its adoption source');
select is(:'older_prompt_error'::text,'PT422 The prior activation does not preserve the current workflow and base execution scope.',
  'an older reviewed activation with the identical revision cannot substitute for the exact predecessor');
select is(:'missing_prompt_smoke_error'::text,'PT422 A current passing smoke test is required for the exact factory candidate.',
  'restoring the exact prompt predecessor still requires fresh smoke against the adopted head');
select ok(:'prompt_smoke_passed'::boolean,'the exact prompt predecessor passes a fresh restoration smoke');
select ok(:'restored_prompt_provenance'::boolean,'restoring the exact prompt predecessor retains its original reviewed routing provenance');
select ok(:'retained_prompt_pin'::boolean,'the prompt rollback preserves the adopted in-flight admission pin');
select ok(:'restored_prompt_admission'::boolean,'new admissions use the exact restored prompt and original reviewed target');

select pg_temp.record_improvement_routing(true) as target_adoption \gset
set constraints factory_routing_activation_improvement_source_fk immediate;
create temp table admitted_after_improvement as
select pg_temp.admit_improvement_routing('After reviewed improvement') as id;
select ok((select before_pin.activation_number = 3 and after_pin.activation_number = 4
  and before_pin.routing_decision->>'mode' = 'active' and after_pin.routing_decision->>'mode' = 'active'
  and before_pin.routing_execution->'configuration' = pg_temp.improvement_routing_configuration(1)
  and after_pin.routing_execution->'configuration' = pg_temp.improvement_routing_configuration(3) - 'scorerRevisionId'
  from admitted_before_improvement old_pin join public.session_factory_admission_inputs before_pin on before_pin.session_id = old_pin.id
  cross join admitted_after_improvement new_pin join public.session_factory_admission_inputs after_pin on after_pin.session_id = new_pin.id),
  'only future admissions use the newly qualified primary while the old pin stays exact');
select ok((select review.source_improvement_adoption_id::text = :'target_adoption'
  and review.reviewed_targets @> jsonb_build_array(jsonb_build_object('ruleId',pg_temp.live_id(202),
    'target','rule_fallback','configuration',pg_temp.improvement_routing_configuration(2)))
  from public.factory_routing_activations review where review.workspace_id = pg_temp.live_id(11)
    and review.activation_number = 4), 'changing the reviewed primary retains its unchanged fallback');

create temp table adopted_routing_revision as
select revision.*
from live_scope scope
join public.factory_definition_activations activation using (workspace_id,factory_id)
join public.factory_definition_revisions revision on (revision.workspace_id,revision.factory_id,revision.id) =
  (activation.workspace_id,activation.factory_id,activation.revision_id)
where activation.activation_number = 4;

-- Move the exact same workflow to a new reviewed routing head before restoring the adopted target.
create temp table later_routing_draft as
select * from pg_temp.save_routing_fixture_draft(4,1,pg_temp.live_id(377),repeat('c',64));
select pg_temp.add_routing_fixture_capability(canonical_digest) from later_routing_draft;
select pg_temp.add_routing_fixture_capability(canonical_digest) from adopted_routing_revision;

select ok(pg_temp.pass_restore_smoke(4,'draft',id,canonical_digest),'the later routing-only draft passes its own smoke')
from later_routing_draft;
create temp table later_routing_activation as
select pg_temp.stage_routing_parity('activate reviewed routing', format(
  'select public.activate_reviewed_factory_routing(%L,%L,%L,4,%L,array[''vercel''],array[''agentCli''])',
  workspace_id,factory_id,created_by,id), array['activationId','revisionId','createdAt']) as receipt
from later_routing_draft;

create temp table adoption_pin_before_restore as
select to_jsonb(input) as receipt from public.session_factory_admission_inputs input
join admitted_after_improvement admitted on admitted.id = input.session_id;

create function pg_temp.restore_adopted_routing(p_expected bigint)
returns public.factory_definition_activations language sql as $$
  select jsonb_populate_record(null::public.factory_definition_activations,
    pg_temp.stage_routing_parity('restore prior routing', format(
      'select to_jsonb(public.rollback_factory_routing_activation(%L,%L,%L,%s,4,%L,array[''vercel''],array[''agentCli'']))',
      scope.workspace_id,scope.factory_id,scope.owner_id,p_expected,target.id), array['id','created_at']))
  from live_scope scope cross join adopted_routing_revision target
$$;
select throws_ok($$select pg_temp.restore_adopted_routing(6)$$,'PT409',null,
  'a stale head cannot restore adoption-backed routing');
select throws_ok($$select pg_temp.restore_adopted_routing(5)$$,'PT422',
  'A current passing smoke test is required for the exact factory candidate.',
  'the adoption-backed target still requires an exact fresh restoration smoke');
select ok(pg_temp.pass_restore_smoke(5,'revision',id,canonical_digest),'the restored revision passes smoke at the later head')
from adopted_routing_revision;

create temp table restored_adoption_routing as select restored.* from pg_temp.restore_adopted_routing(5) restored;
select ok((select restored.activation_number = 6 and restored.previous_activation_number = 5
  and restored.revision_id = target.id and receipt.target_activation_number = 4 and receipt.restored_mode = 'reviewed'
  and review.source_improvement_adoption_id::text = :'target_adoption'
  and (review.draft_id,review.benchmark_evidence_draft_id) is not distinct from (null::uuid,null::uuid)
  and review.reviewed_targets = adopted.reviewed_targets
  from restored_adoption_routing restored
  join public.factory_routing_rollbacks receipt using (workspace_id,factory_id,activation_number)
  join public.factory_routing_activations review using (workspace_id,factory_id,activation_number)
  join public.factory_routing_activations adopted using (workspace_id,factory_id)
  cross join adopted_routing_revision target
  where adopted.activation_number = 4),
  'the canonical rollback appends the exact reviewed adoption provenance and rollback receipt');

create temp table admitted_after_restore as select pg_temp.admit_improvement_routing('After adopted routing restore') as id;
select ok((select input.activation_number = 6 and input.definition_revision_id = target.id
  and input.definition_digest = target.canonical_digest and input.routing_decision->>'mode' = 'active'
  and input.routing_execution->'configuration' = pg_temp.improvement_routing_configuration(3) - 'scorerRevisionId'
  from public.session_factory_admission_inputs input join admitted_after_restore admitted on admitted.id = input.session_id
  cross join adopted_routing_revision target),'a new admission uses the restored reviewed target and exact revision');
select is((select to_jsonb(input) from public.session_factory_admission_inputs input
  join admitted_after_improvement admitted on admitted.id = input.session_id),
  (select receipt from adoption_pin_before_restore),'restoration preserves the original adoption admission pin');

select workspace_id as status_workspace_id, factory_id as status_factory_id from live_scope \gset
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '62300000-0000-4000-9000-000000000001';
set local role authenticated;
select public.get_factory_routing_qualification_status(:'status_workspace_id',:'status_factory_id',4,null)->>'status' as routed_status \gset
select public.get_factory_routing_qualification_status(:'status_workspace_id',:'status_factory_id',6,null)->>'status' as restored_status \gset
reset role;
select is(:'routed_status'::text,'current','routing status recognizes exact adopted benchmark provenance');
select is(:'restored_status'::text,'current','routing qualification recognizes the restored adoption provenance');

-- Improvement target checks: an exact replacement target, a changed execution
-- scope and an unmet constraint, each with the bodies before the stage
-- routing lifecycle change and with the current bodies.
create function pg_temp.assert_improvement_targets(p_label text, p_candidate jsonb) returns text language plpgsql as $$
begin
  perform pg_temp.stage_routing_parity('assert improvement targets', format(
    'select to_jsonb(internal.assert_factory_improvement_routing_targets(%L,%L,%L::jsonb,%L::jsonb)::text)',
    revision.workspace_id, revision.factory_id, p_candidate,
    jsonb_build_array(jsonb_build_object('kind','routing_target','ruleId',pg_temp.live_id(202)))))
  from adopted_routing_revision revision;
  return 'passed';
exception when others then return sqlstate || ' ' || sqlerrm;
end;
$$;
select is(pg_temp.assert_improvement_targets('exact', definition_json::jsonb), 'passed',
  'version 1: an exact replacement target passes the improvement target check') from adopted_routing_revision;
select is(pg_temp.assert_improvement_targets('scope', jsonb_set(definition_json::jsonb, '{toolIds}', '["fixture-tool"]')),
  'PT422 Routing target must preserve execution scope and meet current evidence constraints.',
  'version 1: a changed execution scope fails the improvement target check') from adopted_routing_revision;
select is(pg_temp.assert_improvement_targets('floor',
    jsonb_set(definition_json::jsonb, '{modelRouting,rules,0,constraints,minResolvedTrials}', '10000')),
  'PT422 Routing target must preserve execution scope and meet current evidence constraints.',
  'version 1: an unmet sample minimum fails the improvement target check') from adopted_routing_revision;

select is(mismatches, '[]'::jsonb, 'version 1 parity of the stage routing lifecycle bodies') from pg_temp.stage_routing_parity_report();
select is((select array_agg(distinct call order by call) from stage_routing_parity_calls),
  array['activate reviewed routing','assert improvement targets','record improvement routing','restore prior routing'],
  'the version 1 parity wraps activation, adoption, improvement target checks and rollback');
select * from finish();
rollback;
