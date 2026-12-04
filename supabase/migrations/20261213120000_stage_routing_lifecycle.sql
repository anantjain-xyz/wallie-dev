-- Stage-scoped routing: the lifecycle around a reviewed policy (dark).
--
-- Admission already writes per-stage decisions for a modelRouting.version = 2
-- policy. This migration lets the reviewed lifecycle accept such a policy.
-- Every version 1 path keeps its results and errors. The app's contract and
-- compiler still reject version 2.
--
-- Under version 2 a rule's evidence is the trials of the stage whose slug
-- equals the rule's task class slug (internal.factory_routing_evidence_stage_slug).
-- A version 2 target with no single class slug, such as an unmatched
-- fallback, is invalid_policy.
--
--  * public.activate_reviewed_factory_routing accepts version 2, refuses a
--    version 2 policy that does not escalate unmatched stages, and checks each
--    target against its stage's evidence.
--  * public.activate_factory_routing_canary: under version 2 the class slug
--    must name exactly one stage of the definition, at any position.
--  * public.rollback_factory_routing_activation,
--    internal.record_factory_improvement_routing and
--    internal.assert_factory_improvement_routing_targets check version 2
--    targets against stage evidence. Adoption must keep the policy version
--    and each rule's class slug.
--  * internal.create_factory_workflow_child also refuses a child when any
--    selected stage's execution profile differs from the frozen profile.
--  * public.create_session_command_with_routing_override refuses an override
--    of an escalated stage with the error version 1 gives an escalated task.
--  * internal.pin_session_stage_routing_decisions and
--    internal.validate_factory_stage_routing_decision compare stage ids as
--    uuids, so a pinned id in another spelling still matches.
--  * Under a canary, a stage outside the canary that the baseline activation
--    does not route runs unrouted. Only the canary stage's baseline can refuse
--    a session.
--  * session_stage_routing_execution_identity requires a benchmark candidate
--    key with a non-whitespace character.
--  * internal.factory_benchmark_frontier: with a stage slug, the cohort trial
--    counts come from the stage's trials. Without one, output is unchanged.
--
-- Signatures, owners, grants, security and volatility are unchanged.

-- The stage slug whose evidence a routing target uses: the slug of the
-- target's task class under version 2, else null (the whole comparison).
-- Null under version 2 when the class is missing or ambiguous.
create function internal.factory_routing_evidence_stage_slug(p_policy jsonb, p_task_class_id text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when p_policy->'version' = '2'::jsonb then (
    select case when count(*) = 1 then min(entry.value->>'slug') end
    from jsonb_array_elements(case when jsonb_typeof(p_policy->'taskClasses') = 'array'
      then p_policy->'taskClasses' else '[]'::jsonb end) entry(value)
    where entry.value->>'id' = p_task_class_id)
  end
$$;
revoke all on function internal.factory_routing_evidence_stage_slug(jsonb, text)
  from public, anon, authenticated, service_role;

-- A routed execution names a benchmark candidate key with visible text.
alter table public.session_factory_stage_routing_decisions
  drop constraint session_stage_routing_execution_identity;
alter table public.session_factory_stage_routing_decisions
  add constraint session_stage_routing_execution_identity check ((
    (execution is null or (jsonb_typeof(execution->'configuration') = 'object'
      and jsonb_typeof(execution->'benchmarkCandidateKey') = 'string'
      and execution->>'benchmarkCandidateKey' ~ '\S'))
    and (canary_baseline_execution is null or (jsonb_typeof(canary_baseline_execution->'configuration') = 'object'
      and jsonb_typeof(canary_baseline_execution->'benchmarkCandidateKey') = 'string'
      and canary_baseline_execution->>'benchmarkCandidateKey' ~ '\S'))
  ) is true);

-- Activation ---------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.activate_reviewed_factory_routing(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_expected_activation_number bigint, p_draft_id uuid, p_enabled_sandbox_providers text[], p_required_probes text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  head public.factory_definition_activations;
  draft public.factory_definition_drafts;
  evidence public.factory_routing_draft_evidence;
  activation public.factory_definition_activations;
  prospective public.session_factory_admission_inputs;
  execution_grant public.factory_execution_grants;
  reviewer uuid;
  definition jsonb;
  policy jsonb;
  target record;
  checked record;
  reviewed_targets jsonb := '[]'::jsonb;
begin
  perform internal.assert_checkpoint_publication_service();
  perform pg_advisory_xact_lock(hashtextextended(p_workspace_id::text, 0));
  head := internal.lock_factory_definition_head(p_workspace_id, p_factory_id, p_actor_user_id, p_expected_activation_number);
  if p_draft_id is null or internal.latest_factory_draft_id(p_workspace_id, p_factory_id, p_expected_activation_number)
    is distinct from p_draft_id then
    raise exception 'The factory draft changed. Reload before activating reviewed routing.' using errcode = 'PT409';
  end if;
  select * into strict draft from public.factory_definition_drafts saved
  where (saved.workspace_id, saved.factory_id, saved.id) = (p_workspace_id, p_factory_id, p_draft_id);
  select * into evidence from public.factory_routing_draft_evidence receipt
  where (receipt.workspace_id, receipt.factory_id) = (p_workspace_id, p_factory_id)
    and receipt.draft_id in (draft.id, draft.routing_evidence_source_draft_id)
  order by (receipt.draft_id = draft.id) desc limit 1;
  if not found then raise exception 'Review a routing draft with qualified benchmark evidence first.' using errcode = 'PT422'; end if;
  definition := draft.definition_json::jsonb;
  policy := definition->'modelRouting';
  if (policy->'version' is distinct from '1'::jsonb and policy->'version' is distinct from '2'::jsonb)
    or jsonb_typeof(policy->'taskClasses') is distinct from 'array'
    or jsonb_typeof(policy->'rules') is distinct from 'array' then
    raise exception 'The reviewed draft does not contain a valid routing policy.' using errcode = 'PT422';
  end if;
  -- Version 2 decides per stage and never falls back for an unmatched stage.
  if policy->'version' = '2'::jsonb and policy#>>'{onUnmatched,kind}' is distinct from 'escalate' then
    raise exception 'A version 2 routing policy must escalate unmatched stages.' using errcode = 'PT422';
  end if;
  perform internal.qualify_factory_routing_draft(p_workspace_id, p_factory_id, p_actor_user_id,
    evidence.experiment_id, evidence.candidate_key, (evidence.evidence#>>'{suite,revisionId}')::uuid,
    (evidence.evidence->>'scorerRevisionId')::uuid, definition, (evidence.evidence->>'ruleId')::uuid);

  -- The canonical publisher owns materialization, current authorization,
  -- smoke proof, expected-head comparison, and activation history.
  activation := public.publish_factory_definition_draft(p_workspace_id, p_factory_id, p_actor_user_id,
    p_expected_activation_number, p_draft_id, p_enabled_sandbox_providers, p_required_probes);
  select member.id into strict reviewer from public.workspace_members member
  where (member.workspace_id, member.user_id) = (p_workspace_id, p_actor_user_id)
    and member.kind = 'human' and member.is_active and member.role in ('owner', 'admin') for share;
  prospective.workspace_id := p_workspace_id;
  prospective.factory_id := p_factory_id;
  prospective.github_repository_id := (definition->>'repositoryId')::uuid;
  prospective.execution_policy_revision_id := (definition->>'executionPolicyRevisionId')::uuid;
  if definition ? 'executionGrant' then
    execution_grant := internal.resolve_definition_execution_grant(p_workspace_id, p_factory_id, definition,
      prospective.github_repository_id, prospective.execution_policy_revision_id);
    prospective.execution_grant_id := execution_grant.id;
    prospective.execution_grant_version := execution_grant.version;
    prospective.credential_owner_service_principal_id := execution_grant.service_principal_id;
  else
    prospective.credential_owner_member_id := reviewer;
  end if;
  for target in
    select rule.value->>'id' as rule_id, 'primary' as source, rule.value->'configuration' as configuration,
      rule.value->'constraints' as constraints, rule.value->>'taskClassId' as task_class_id
    from jsonb_array_elements(policy->'rules') rule(value)
    union all
    select rule.value->>'id', 'rule_fallback', rule.value#>'{onUnavailable,configuration}', rule.value->'constraints',
      rule.value->>'taskClassId'
    from jsonb_array_elements(policy->'rules') rule(value) where rule.value#>>'{onUnavailable,kind}' = 'fallback'
    union all
    select null, 'unmatched_fallback', policy#>'{onUnmatched,configuration}', policy#>'{onUnmatched,constraints}', null
    where policy#>>'{onUnmatched,kind}' = 'fallback'
  loop
    -- Version 2 checks a target against the evidence of its class's stage.
    if policy->'version' = '2'::jsonb
      and internal.factory_routing_evidence_stage_slug(policy, target.task_class_id) is null then
      raise exception 'A reviewed routing target is unavailable (%)', 'invalid_policy' using errcode = 'PT422';
    end if;
    select * into checked from internal.check_factory_model_routing_target(prospective, null::public.sessions,
      target.configuration, target.constraints, internal.factory_routing_evidence_stage_slug(policy, target.task_class_id));
    if checked.reason is not null or checked.benchmark_candidate_key is null then
      raise exception 'A reviewed routing target is unavailable (%)', coalesce(checked.reason, 'configuration_unavailable')
        using errcode = 'PT422';
    end if;
    perform internal.assert_current_reviewed_routing_evidence(p_workspace_id, p_factory_id, target.configuration);
    perform internal.make_factory_routing_execution(prospective, definition, target.configuration, checked.benchmark_candidate_key);
    reviewed_targets := reviewed_targets || jsonb_build_array(jsonb_build_object(
      'ruleId', target.rule_id, 'target', target.source, 'configuration', target.configuration));
  end loop;

  insert into public.factory_routing_activations(workspace_id, factory_id, activation_number, revision_id,
    previous_activation_number, previous_revision_id, draft_id, draft_digest, benchmark_evidence_draft_id,
    reviewed_by_member_id, reviewed_targets)
  values (p_workspace_id, p_factory_id, activation.activation_number, activation.revision_id,
    head.activation_number, head.revision_id, draft.id, draft.canonical_digest, evidence.draft_id, reviewer, reviewed_targets);
  return jsonb_build_object('activationId', activation.id, 'activationNumber', activation.activation_number,
    'revisionId', activation.revision_id, 'previousActivationNumber', head.activation_number,
    'previousRevisionId', head.revision_id, 'draftId', draft.id, 'draftDigest', draft.canonical_digest,
    'createdAt', activation.created_at);
end;
$function$;

-- Canary designation ------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.activate_factory_routing_canary(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_expected_activation_number bigint, p_draft_id uuid, p_enabled_sandbox_providers text[], p_required_probes text[], p_task_class_id uuid, p_candidate_bps integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  activation jsonb;
  candidate public.factory_routing_activations;
  designation public.factory_routing_canaries;
  baseline public.factory_definition_revisions;
  prospective public.session_factory_admission_inputs;
  execution_grant public.factory_execution_grants;
  baseline_definition jsonb;
  candidate_definition jsonb;
  selected_slug text;
  stage_count bigint;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_task_class_id is null or not coalesce(p_candidate_bps between 1 and 9999, false) then
    raise exception 'Select a task class and a candidate enrollment between 1 and 9999 basis points.' using errcode = '22023';
  end if;

  -- Publishing and designation share the same workspace and factory fences.
  -- Any rejected designation rolls back publication before it is visible to admissions.
  activation := public.activate_reviewed_factory_routing(p_workspace_id, p_factory_id, p_actor_user_id,
    p_expected_activation_number, p_draft_id, p_enabled_sandbox_providers, p_required_probes);
  select * into strict candidate from public.factory_routing_activations review
  where (review.workspace_id, review.factory_id, review.activation_number, review.revision_id) =
    (p_workspace_id, p_factory_id, (activation->>'activationNumber')::bigint, (activation->>'revisionId')::uuid);
  select * into baseline from public.factory_definition_revisions revision
  where (revision.workspace_id, revision.factory_id, revision.id) =
    (p_workspace_id, p_factory_id, candidate.previous_revision_id);
  if not found or candidate.previous_activation_number is null then
    raise exception 'A canary requires an existing factory activation for its baseline.' using errcode = 'PT422';
  end if;
  if exists (select 1 from public.factory_routing_canaries prior
    where (prior.workspace_id, prior.factory_id, prior.activation_number) =
      (p_workspace_id, p_factory_id, candidate.previous_activation_number)) then
    raise exception 'The previous activation already contains a canary and cannot be used as a single baseline.' using errcode = 'PT422';
  end if;
  select definition_json::jsonb into strict candidate_definition from public.factory_definition_revisions revision
  where (revision.workspace_id, revision.factory_id, revision.id) = (p_workspace_id, p_factory_id, candidate.revision_id);
  baseline_definition := baseline.definition_json::jsonb;
  if baseline_definition - 'modelRouting' is distinct from candidate_definition - 'modelRouting' then
    raise exception 'A routing canary requires the same workflow and base execution profile as its baseline.' using errcode = 'PT422';
  end if;

  select entry.value->>'slug' into selected_slug
  from jsonb_array_elements(candidate_definition#>'{modelRouting,taskClasses}') entry(value)
  where entry.value->>'id' = p_task_class_id::text;
  -- Version 2 routes every stage: the class may name a stage at any position,
  -- but only one, because a session can have only one canary-eligible stage.
  if candidate_definition#>'{modelRouting,version}' = '2'::jsonb then
    stage_count := (select count(*) from jsonb_array_elements(case when jsonb_typeof(candidate_definition->'stages') = 'array'
      then candidate_definition->'stages' else '[]'::jsonb end) stage(value)
      where stage.value->>'slug' = selected_slug);
    if stage_count > 1 then
      raise exception 'Only one stage of a session can be canary-eligible.' using errcode = 'PT422';
    end if;
    if stage_count = 0 or not exists (
      select 1 from public.factory_routing_draft_evidence receipt
      cross join jsonb_array_elements(candidate_definition#>'{modelRouting,rules}') rule(value)
      where (receipt.workspace_id, receipt.factory_id, receipt.draft_id) =
        (p_workspace_id, p_factory_id, candidate.benchmark_evidence_draft_id)
        and receipt.evidence->>'ruleId' = rule.value->>'id'
        and rule.value->>'taskClassId' = p_task_class_id::text
    ) then
      raise exception 'Select a workflow stage’s task class with exact reviewed benchmark evidence.' using errcode = 'PT422';
    end if;
  elsif selected_slug is null or selected_slug is distinct from candidate_definition#>>'{stages,0,slug}' or not exists (
    select 1 from public.factory_routing_draft_evidence receipt
    cross join jsonb_array_elements(candidate_definition#>'{modelRouting,rules}') rule(value)
    where (receipt.workspace_id, receipt.factory_id, receipt.draft_id) =
      (p_workspace_id, p_factory_id, candidate.benchmark_evidence_draft_id)
      and receipt.evidence->>'ruleId' = rule.value->>'id'
      and rule.value->>'taskClassId' = p_task_class_id::text
  ) then
    raise exception 'Select the workflow’s first task class with exact reviewed benchmark evidence.' using errcode = 'PT422';
  end if;
  insert into public.factory_routing_canaries(workspace_id, factory_id, activation_number, baseline_activation_number,
    candidate_revision_id, baseline_revision_id, task_class_id, task_class_slug, candidate_bps)
  values (p_workspace_id, p_factory_id, candidate.activation_number, candidate.previous_activation_number,
    candidate.revision_id, baseline.id, p_task_class_id, selected_slug, p_candidate_bps) returning * into designation;
  prospective.workspace_id := p_workspace_id;
  prospective.factory_id := p_factory_id;
  prospective.github_repository_id := (candidate_definition->>'repositoryId')::uuid;
  prospective.execution_policy_revision_id := (candidate_definition->>'executionPolicyRevisionId')::uuid;
  if candidate_definition ? 'executionGrant' then
    execution_grant := internal.resolve_definition_execution_grant(p_workspace_id, p_factory_id, candidate_definition,
      prospective.github_repository_id, prospective.execution_policy_revision_id);
    prospective.execution_grant_id := execution_grant.id;
    prospective.execution_grant_version := execution_grant.version;
    prospective.credential_owner_service_principal_id := execution_grant.service_principal_id;
  else
    prospective.credential_owner_member_id := candidate.reviewed_by_member_id;
  end if;
  perform internal.make_factory_routing_canary_baseline(designation, prospective,
    null::public.sessions, candidate_definition, selected_slug);
  return activation;
end;
$function$;

-- Rollback -----------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rollback_factory_routing_activation(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_expected_activation_number bigint, p_target_activation_number bigint, p_revision_id uuid, p_enabled_sandbox_providers text[], p_required_probes text[])
 RETURNS factory_definition_activations
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  head public.factory_definition_activations;
  baseline public.factory_definition_activations;
  designation public.factory_routing_canaries;
  prior_review public.factory_routing_activations;
  evidence public.factory_routing_draft_evidence;
  restored public.factory_definition_activations;
  prospective public.session_factory_admission_inputs;
  execution_grant public.factory_execution_grants;
  reviewer uuid;
  workflow jsonb;
  workflow_digest text;
  head_workflow jsonb;
  head_digest text;
  target record;
  checked record;
  restored_targets jsonb := '[]'::jsonb;
  restoring_reviewed boolean;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_target_activation_number is null or p_target_activation_number <= 0 or p_revision_id is null then
    raise exception 'Select an exact prior factory activation.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_workspace_id::text,0));
  head := internal.lock_factory_definition_head(p_workspace_id,p_factory_id,p_actor_user_id,p_expected_activation_number);
  if p_target_activation_number >= p_expected_activation_number then
    raise exception 'Select a factory activation earlier than the current head.' using errcode = 'PT409';
  end if;
  select * into baseline from public.factory_definition_activations activation
  where (activation.workspace_id,activation.factory_id,activation.activation_number,activation.revision_id) =
    (p_workspace_id,p_factory_id,p_target_activation_number,p_revision_id);
  if not found then raise exception 'The exact prior factory activation is unavailable.' using errcode = 'P0002'; end if;
  select * into designation from public.factory_routing_canaries canary
  where (canary.workspace_id,canary.factory_id,canary.activation_number) =
    (p_workspace_id,p_factory_id,baseline.activation_number);
  if found then
    raise exception 'The selected activation contains a canary. Select its earlier baseline activation %.',
      designation.baseline_activation_number using errcode = 'PT422';
  end if;

  select * into prior_review from public.factory_routing_activations reviewed
  where (reviewed.workspace_id,reviewed.factory_id,reviewed.activation_number,reviewed.revision_id) =
    (p_workspace_id,p_factory_id,baseline.activation_number,baseline.revision_id);
  restoring_reviewed := found;
  select revision.definition_json::jsonb,revision.canonical_digest into strict workflow,workflow_digest
  from public.factory_definition_revisions revision
  where (revision.workspace_id,revision.factory_id,revision.id) = (p_workspace_id,p_factory_id,baseline.revision_id);
  if restoring_reviewed or exists (
    select 1 from public.factory_routing_activations reviewed
    where (reviewed.workspace_id,reviewed.factory_id,reviewed.activation_number) =
      (p_workspace_id,p_factory_id,head.activation_number)
  ) then
    select revision.definition_json::jsonb,revision.canonical_digest into strict head_workflow,head_digest
    from public.factory_definition_revisions revision
    where (revision.workspace_id,revision.factory_id,revision.id) = (p_workspace_id,p_factory_id,head.revision_id);
    if workflow - 'modelRouting' is distinct from head_workflow - 'modelRouting' then
      if not exists (
        select 1 from internal.factory_improvement_adoptions adoption
        where (adoption.workspace_id,adoption.factory_id,adoption.activation_number,adoption.adopted_revision_id,adoption.adopted_digest) =
          (p_workspace_id,p_factory_id,head.activation_number,head.revision_id,head_digest)
          and (adoption.baseline_activation_number,adoption.baseline_revision_id,adoption.baseline_digest) =
            (baseline.activation_number,baseline.revision_id,workflow_digest)
      ) then
        raise exception 'The prior activation does not preserve the current workflow and base execution scope.' using errcode = 'PT422';
      end if;
      perform internal.assert_factory_skill_bundle_available(p_workspace_id,p_factory_id,workflow->'skillIds');
    end if;
  end if;
  select member.id into strict reviewer from public.workspace_members member
  where (member.workspace_id,member.user_id) = (p_workspace_id,p_actor_user_id)
    and member.kind = 'human' and member.is_active and member.role in ('owner','admin') for share;
  if restoring_reviewed then
    -- An adoption source already binds this reviewed revision and digest.
    -- Both provenance paths still revalidate every retained target below.
    if prior_review.source_improvement_adoption_id is null then
      select * into evidence from public.factory_routing_draft_evidence receipt
      where (receipt.workspace_id,receipt.factory_id,receipt.draft_id) =
        (p_workspace_id,p_factory_id,prior_review.benchmark_evidence_draft_id);
      if not found then raise exception 'The prior reviewed activation lacks its exact benchmark evidence.' using errcode = 'PT422'; end if;
      perform internal.qualify_factory_routing_draft(p_workspace_id,p_factory_id,p_actor_user_id,
        evidence.experiment_id,evidence.candidate_key,(evidence.evidence#>>'{suite,revisionId}')::uuid,
        (evidence.evidence->>'scorerRevisionId')::uuid,workflow,(evidence.evidence->>'ruleId')::uuid);
    end if;
    prospective.workspace_id := p_workspace_id;
    prospective.factory_id := p_factory_id;
    prospective.github_repository_id := (workflow->>'repositoryId')::uuid;
    prospective.execution_policy_revision_id := (workflow->>'executionPolicyRevisionId')::uuid;
    if workflow ? 'executionGrant' then
      execution_grant := internal.resolve_definition_execution_grant(p_workspace_id,p_factory_id,workflow,
        prospective.github_repository_id,prospective.execution_policy_revision_id);
      prospective.execution_grant_id := execution_grant.id;
      prospective.execution_grant_version := execution_grant.version;
      prospective.credential_owner_service_principal_id := execution_grant.service_principal_id;
    else
      prospective.credential_owner_member_id := reviewer;
    end if;
    for target in select option.* from internal.factory_routing_policy_targets(workflow->'modelRouting') option
    loop
      perform internal.assert_current_reviewed_routing_evidence(p_workspace_id,p_factory_id,target.configuration);
      -- Version 2 checks a target against the evidence of its class's stage.
      if workflow#>'{modelRouting,version}' = '2'::jsonb
        and internal.factory_routing_evidence_stage_slug(workflow->'modelRouting',target.task_class_id) is null then
        raise exception 'The prior reviewed routing target is unavailable (%)','invalid_policy' using errcode = 'PT422';
      end if;
      select * into checked from internal.check_factory_model_routing_target(prospective,null::public.sessions,
        target.configuration,target.constraints,
        internal.factory_routing_evidence_stage_slug(workflow->'modelRouting',target.task_class_id));
      if checked.reason is not null or checked.benchmark_candidate_key is null then
        raise exception 'The prior reviewed routing target is unavailable (%)',coalesce(checked.reason,'configuration_unavailable')
          using errcode = 'PT422';
      end if;
      perform internal.make_factory_routing_execution(prospective,workflow,target.configuration,checked.benchmark_candidate_key);
      restored_targets := restored_targets || jsonb_build_array(jsonb_build_object(
        'ruleId',target.rule_id,'target',target.target,'configuration',target.configuration));
    end loop;
    if jsonb_array_length(restored_targets) = 0
      or jsonb_array_length(restored_targets) <> jsonb_array_length(prior_review.reviewed_targets)
      or not restored_targets @> prior_review.reviewed_targets or not prior_review.reviewed_targets @> restored_targets then
      raise exception 'The prior activation does not match its exact reviewed routing targets.' using errcode = 'PT422';
    end if;
  end if;

  restored := internal.rollback_factory_definition_at_head(p_workspace_id,p_factory_id,p_actor_user_id,
    p_expected_activation_number,p_revision_id,p_enabled_sandbox_providers,p_required_probes);
  if restoring_reviewed then
    insert into public.factory_routing_activations(workspace_id,factory_id,activation_number,revision_id,
      previous_activation_number,previous_revision_id,draft_id,draft_digest,benchmark_evidence_draft_id,
      source_improvement_adoption_id,reviewed_by_member_id,reviewed_targets)
    values (p_workspace_id,p_factory_id,restored.activation_number,restored.revision_id,
      head.activation_number,head.revision_id,prior_review.draft_id,prior_review.draft_digest,
      prior_review.benchmark_evidence_draft_id,prior_review.source_improvement_adoption_id,reviewer,restored_targets);
  end if;
  insert into public.factory_routing_rollbacks(workspace_id,factory_id,activation_number,previous_activation_number,
    target_activation_number,target_revision_id,restored_mode,actor_member_id)
  values (p_workspace_id,p_factory_id,restored.activation_number,head.activation_number,baseline.activation_number,
    baseline.revision_id,case when restoring_reviewed then 'reviewed' else 'shadow' end,reviewer);
  return restored;
end;
$function$;

-- Improvement adoption ----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION internal.record_factory_improvement_routing(adoption internal.factory_improvement_adoptions, p_actor_user_id uuid, p_baseline jsonb, p_candidate jsonb, p_edits jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  prior_review public.factory_routing_activations;
  prospective public.session_factory_admission_inputs;
  execution_grant public.factory_execution_grants;
  target record;
  checked record;
  baseline_targets jsonb;
  adopted_targets jsonb := '[]'::jsonb;
  suite_revision_id uuid;
  scorer_revision_id uuid;
  qualification_definition jsonb;
  rule_index text;
begin
  if exists (
    select 1 from public.factory_routing_canaries canary
    where (canary.workspace_id,canary.factory_id,canary.activation_number) =
      (adoption.workspace_id,adoption.factory_id,adoption.baseline_activation_number)
  ) then
    raise exception 'Resolve the active routing canary before adopting an improvement.' using errcode = 'PT409';
  end if;
  select * into prior_review from public.factory_routing_activations reviewed
  where (reviewed.workspace_id,reviewed.factory_id,reviewed.activation_number,reviewed.revision_id,reviewed.draft_digest) =
    (adoption.workspace_id,adoption.factory_id,adoption.baseline_activation_number,adoption.baseline_revision_id,adoption.baseline_digest);
  -- A saved routing policy without reviewed activation still runs in shadow.
  if not found then return; end if;

  select coalesce(jsonb_agg(jsonb_build_object('ruleId', option.rule_id, 'target', option.target,
    'configuration', option.configuration)), '[]'::jsonb) into baseline_targets
  from internal.factory_routing_policy_targets(p_baseline->'modelRouting') option;
  if jsonb_array_length(baseline_targets) = 0
    or jsonb_array_length(baseline_targets) <> jsonb_array_length(prior_review.reviewed_targets)
    or not (baseline_targets @> prior_review.reviewed_targets and prior_review.reviewed_targets @> baseline_targets) then
    raise exception 'The active configuration differs from its reviewed routing targets.' using errcode = 'PT409';
  end if;

  prospective.workspace_id := adoption.workspace_id;
  prospective.factory_id := adoption.factory_id;
  prospective.github_repository_id := (p_candidate->>'repositoryId')::uuid;
  prospective.execution_policy_revision_id := (p_candidate->>'executionPolicyRevisionId')::uuid;
  if p_candidate ? 'executionGrant' then
    execution_grant := internal.resolve_definition_execution_grant(adoption.workspace_id,adoption.factory_id,p_candidate,
      prospective.github_repository_id,prospective.execution_policy_revision_id);
    prospective.execution_grant_id := execution_grant.id;
    prospective.execution_grant_version := execution_grant.version;
    prospective.credential_owner_service_principal_id := execution_grant.service_principal_id;
  else
    prospective.credential_owner_member_id := adoption.actor_member_id;
  end if;

  for target in
    select proposed.*, previous.configuration as previous_configuration,
      previous.task_class_id as previous_task_class_id, previous.constraints as previous_constraints
    from internal.factory_routing_policy_targets(p_candidate->'modelRouting') proposed
    left join internal.factory_routing_policy_targets(p_baseline->'modelRouting') previous
      on proposed.rule_id is not distinct from previous.rule_id and proposed.target = previous.target
    order by proposed.rule_id, proposed.target
  loop
    -- The policy version and, under version 2, the class slug (the stage the
    -- evidence comes from) are part of the reviewed scope.
    if target.previous_configuration is null
      or (target.task_class_id,target.constraints) is distinct from (target.previous_task_class_id,target.previous_constraints)
      or p_candidate#>'{modelRouting,version}' is distinct from p_baseline#>'{modelRouting,version}'
      or internal.factory_routing_evidence_stage_slug(p_candidate->'modelRouting',target.task_class_id) is distinct from
        internal.factory_routing_evidence_stage_slug(p_baseline->'modelRouting',target.previous_task_class_id) then
      raise exception 'Adoption must preserve the reviewed routing policy scope.' using errcode = 'PT422';
    end if;
    perform internal.assert_current_reviewed_routing_evidence(adoption.workspace_id,adoption.factory_id,target.configuration);
    if p_candidate#>'{modelRouting,version}' = '2'::jsonb
      and internal.factory_routing_evidence_stage_slug(p_candidate->'modelRouting',target.task_class_id) is null then
      raise exception 'The reviewed routing target is unavailable (%)','invalid_policy' using errcode = 'PT422';
    end if;
    select * into checked from internal.check_factory_model_routing_target(prospective,null::public.sessions,
      target.configuration,target.constraints,
      internal.factory_routing_evidence_stage_slug(p_candidate->'modelRouting',target.task_class_id));
    if checked.reason is not null or checked.benchmark_candidate_key is null then
      raise exception 'The reviewed routing target is unavailable (%)',coalesce(checked.reason,'configuration_unavailable')
        using errcode = 'PT422';
    end if;
    perform internal.make_factory_routing_execution(prospective,p_candidate,target.configuration,checked.benchmark_candidate_key);
    if target.configuration is distinct from target.previous_configuration then
      if target.target <> 'primary' or not exists (
        select 1 from jsonb_array_elements(p_edits) edit(value)
        where (edit.value->>'kind',edit.value->>'ruleId',edit.value->'from',edit.value->'to') =
          ('routing_target',target.rule_id,target.previous_configuration,target.configuration)
      ) then
        raise exception 'A changed routing target requires the exact reviewed improvement edit.' using errcode = 'PT422';
      end if;
      select experiment.suite_revision_id,dimension.scorer_revision_id into strict suite_revision_id,scorer_revision_id
      from public.factory_benchmark_experiments experiment
      join public.factory_benchmark_evaluation_dimensions dimension
        on (dimension.workspace_id,dimension.factory_id,dimension.experiment_id) =
          (experiment.workspace_id,experiment.factory_id,experiment.id)
      where (experiment.workspace_id,experiment.factory_id,experiment.id) =
        (adoption.workspace_id,adoption.factory_id,(target.configuration->>'experimentId')::uuid)
        and (target.configuration->>'scorerRevisionId' is null
          or dimension.scorer_revision_id::text = target.configuration->>'scorerRevisionId');
      qualification_definition := p_candidate;
      if target.configuration->>'scorerRevisionId' is null then
        -- A target with an omitted scorer resolves to the single dimension
        -- checked above. The M09 qualifier expects that ID in its input.
        select (rule.position - 1)::text into strict rule_index
        from jsonb_array_elements(p_candidate#>'{modelRouting,rules}') with ordinality rule(value,position)
        where rule.value->>'id' = target.rule_id;
        qualification_definition := jsonb_set(p_candidate,
          array['modelRouting','rules',rule_index,'configuration','scorerRevisionId'],to_jsonb(scorer_revision_id));
      end if;
      perform internal.qualify_factory_routing_draft(adoption.workspace_id,adoption.factory_id,p_actor_user_id,
        (target.configuration->>'experimentId')::uuid,checked.benchmark_candidate_key,suite_revision_id,
        scorer_revision_id,qualification_definition,target.rule_id::uuid);
    end if;
    adopted_targets := adopted_targets || jsonb_build_array(jsonb_build_object(
      'ruleId',target.rule_id,'target',target.target,'configuration',target.configuration));
  end loop;
  if jsonb_array_length(adopted_targets) <> jsonb_array_length(baseline_targets) then
    raise exception 'Adoption must retain every reviewed routing choice.' using errcode = 'PT422';
  end if;

  insert into public.factory_routing_activations(workspace_id,factory_id,activation_number,revision_id,
    previous_activation_number,previous_revision_id,draft_digest,source_improvement_adoption_id,
    reviewed_by_member_id,reviewed_targets)
  values(adoption.workspace_id,adoption.factory_id,adoption.activation_number,adoption.adopted_revision_id,
    adoption.baseline_activation_number,adoption.baseline_revision_id,adoption.adopted_digest,adoption.id,
    adoption.actor_member_id,adopted_targets);
end;
$function$;

CREATE OR REPLACE FUNCTION internal.assert_factory_improvement_routing_targets(p_workspace_id uuid, p_factory_id uuid, p_candidate jsonb, p_edits jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  scope_keys text[] := array['repositoryId','pipelineId','sandboxProvider','executionGrant','credentialBindingId',
    'executionPolicyRevisionId','deliveryPolicyRevisionId','writableRepositoryIds','readContextRepositoryIds',
    'contextDocuments','toolIds','skillIds','mcpManifest'];
  target record;
  selected public.factory_benchmark_experiment_candidates;
  target_definition jsonb;
begin
  for target in
    select routing.* from internal.factory_routing_policy_targets(p_candidate->'modelRouting') routing
    where exists (select 1 from jsonb_array_elements(p_edits) edit
      where edit->>'kind' = 'skill_revision' or
        (edit->>'kind' = 'routing_target' and edit->>'ruleId' = routing.rule_id and routing.target = 'primary'))
  loop
    perform internal.assert_current_reviewed_routing_evidence(p_workspace_id, p_factory_id, target.configuration);
    select * into selected from public.factory_benchmark_experiment_candidates candidate
    where (candidate.workspace_id, candidate.factory_id, candidate.experiment_id::text, candidate.definition_revision_id::text,
      candidate.qualification_id::text, candidate.canonical_model_key, candidate.harness, candidate.worker_runtime) =
      (p_workspace_id, p_factory_id, target.configuration->>'experimentId', target.configuration->>'definitionRevisionId',
       target.configuration->>'qualificationId', target.configuration->>'modelKey', target.configuration->>'harness',
       target.configuration->>'workerRuntime')
    order by candidate.candidate_key limit 1;
    if not found then
      raise exception 'Replacement routing target requires an exact qualified candidate.' using errcode = 'PT422';
    end if;
    select revision.definition_json::jsonb into target_definition from public.factory_definition_revisions revision
    where (revision.workspace_id, revision.factory_id, revision.id, revision.canonical_digest) =
      (p_workspace_id, p_factory_id, selected.definition_revision_id, selected.definition_digest);
    if target_definition is null
      or exists (select 1 from unnest(scope_keys) key where p_candidate->key is distinct from target_definition->key)
      or (p_candidate ? 'executionGrant' and target.configuration->>'agentId' is distinct from
        p_candidate#>>'{implementationAgent,agentId}')
      or (jsonb_array_length(p_candidate#>'{mcpManifest,servers}') > 0 and target.configuration->>'harness' is distinct from
        p_candidate#>>'{agent,provider}')
      -- Version 2 needs the class's stage and judges only that stage's evidence.
      or (p_candidate#>'{modelRouting,version}' = '2'::jsonb
        and internal.factory_routing_evidence_stage_slug(p_candidate->'modelRouting', target.task_class_id) is null)
      or internal.factory_model_routing_evidence_reason(p_workspace_id, p_factory_id, selected.experiment_id,
        selected.candidate_key, target.configuration->>'scorerRevisionId', target.constraints,
        internal.factory_routing_evidence_stage_slug(p_candidate->'modelRouting', target.task_class_id)) is not null then
      raise exception 'Routing target must preserve execution scope and meet current evidence constraints.' using errcode = 'PT422';
    end if;
  end loop;
end;
$function$;

-- Workflow children --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION internal.create_factory_workflow_child(execution internal.factory_workflow_executions, p_parent_session_id uuid, p_target_occurrence_id uuid, p_target_node_id text, p_source_checkpoint_run_id uuid, source_repository_id uuid, p_source_transition_id uuid, p_source_route_occurrence_id uuid, p_source_route_decision_id uuid, p_source_branch_slot_id uuid, p_title text, p_prompt_md text, intent_title_hash text, intent_prompt_hash text)
 RETURNS TABLE(child_session_id uuid, job_id uuid, run_id uuid, created boolean)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  p_root_session_id uuid := execution.root_session_id;
  p_workspace_id uuid := execution.workspace_id;
  p_factory_id uuid := execution.factory_id;
  root public.sessions;
  parent public.sessions;
  plan jsonb;
  target_node jsonb;
  target_profile jsonb;
  existing_children bigint;
  child_profile public.factory_definition_revisions;
  root_definition jsonb;
  parent_definition jsonb;
  child_definition jsonb;
  actual_child_definition jsonb;
  child_session public.sessions;
  root_grant public.factory_execution_grants;
  parent_grant public.factory_execution_grants;
  child_grant public.factory_execution_grants;
  root_envelope public.factory_execution_grants;
  parent_envelope public.factory_execution_grants;
  secondary_writer internal.factory_workflow_repository_writers;
  actor internal.session_mutation_actor;
  child record;
begin
  select session.* into strict root from public.sessions session
  where (session.id, session.workspace_id, session.factory_id) = (p_root_session_id, p_workspace_id, p_factory_id);
  select session.* into strict parent from public.sessions session
  where (session.id, session.workspace_id, session.factory_id) = (p_parent_session_id, p_workspace_id, p_factory_id);
  plan := execution.workflow_json::jsonb;
  select node into strict target_node from jsonb_array_elements(plan->'nodes') node where node->>'id' = p_target_node_id;
  target_profile := plan#>array['delegationPolicy', 'targets', p_target_node_id];
  select count(*) into existing_children from internal.factory_workflow_delegations receipt
  where receipt.root_session_id = p_root_session_id;
  if existing_children >= (plan#>>'{delegationPolicy,maxChildren}')::integer then
    raise exception 'The workflow root has no remaining delegated child capacity.'
      using errcode = 'PT409', detail = 'workflow_child_limit';
  end if;
  select revision.* into child_profile from public.factory_definition_revisions revision
  where (revision.workspace_id, revision.factory_id, revision.id::text, revision.canonical_digest) =
    (p_workspace_id, p_factory_id, target_profile->>'definitionRevisionId', target_profile->>'definitionDigest')
    and exists (select 1 from public.factory_definition_activations activation
      where (activation.workspace_id, activation.factory_id, activation.revision_id) =
        (revision.workspace_id, revision.factory_id, revision.id));
  child_definition := child_profile.definition_json::jsonb;
  if not found or child_definition#>>'{implementationAgent,promptRevisionId}' is distinct from target_node->>'agentPromptRevisionId'
    or child_definition#>>'{implementationAgent,agentId}' is null
    or child_definition->>'repositoryId' is distinct from source_repository_id::text then
    raise exception 'The frozen child profile does not match the declared agent and parent source.' using errcode = 'PT422';
  end if;
  if exists (select 1 from public.delivery_policy_revisions delivery
    where (delivery.id::text, delivery.workspace_id) = (child_definition->>'deliveryPolicyRevisionId', p_workspace_id)
      and delivery.requirements->>'deliveryMode' = 'code'
      and delivery.requirements->'requireArtifactApprovalForDelivery' = 'true'::jsonb) then
    raise exception 'The child delivery policy requires a pull request that delegated children cannot publish.' using errcode = 'PT422';
  end if;

  root_definition := internal.pinned_session_execution_definition(root);
  select grant_row.* into root_grant from public.session_factory_admission_inputs pin
  join public.factory_execution_grants grant_row on (grant_row.workspace_id, grant_row.factory_id, grant_row.id, grant_row.version) =
    (pin.workspace_id, pin.factory_id, pin.execution_grant_id, pin.execution_grant_version)
  where pin.session_id = root.id;
  if parent.id = root.id then
    parent_definition := root_definition;
    parent_grant := root_grant;
  else
    parent_definition := internal.pinned_session_execution_definition(parent);
    select grant_row.* into parent_grant from public.session_factory_admission_inputs pin
    join public.factory_execution_grants grant_row on (grant_row.workspace_id, grant_row.factory_id, grant_row.id, grant_row.version) =
      (pin.workspace_id, pin.factory_id, pin.execution_grant_id, pin.execution_grant_version)
    where pin.session_id = parent.id;
  end if;
  child_grant := internal.resolve_definition_execution_grant(p_workspace_id, p_factory_id, child_definition,
    source_repository_id, (child_definition->>'executionPolicyRevisionId')::uuid);
  root_envelope := root_grant;
  parent_envelope := parent_grant;
  if source_repository_id is distinct from parent_grant.github_repository_id and p_source_branch_slot_id is not null then
    select writer.* into secondary_writer from internal.factory_workflow_branch_slots slot
    join internal.factory_workflow_branch_groups manifest
      on (manifest.root_session_id, manifest.group_id) = (slot.root_session_id, slot.group_id)
    join internal.factory_workflow_repository_writers writer
      on (writer.graph_revision_id, writer.join_node_id, writer.repository_id) =
        (execution.graph_revision_id, manifest.join_node_id, source_repository_id)
      and slot.branch_edge_id = any(writer.branch_edge_ids)
    where (slot.root_session_id, slot.slot_id, manifest.parent_session_id, manifest.source_checkpoint_run_id) =
      (p_root_session_id, p_source_branch_slot_id, p_parent_session_id, p_source_checkpoint_run_id);
    if (secondary_writer.grant_id, secondary_writer.grant_version) is distinct from (child_grant.id, child_grant.version) then
      raise exception 'The branch has no exact approved repository writer.' using errcode = '42501';
    end if;
    -- The explicit graph writer grants this one repository. Every other
    -- inherited bound still applies to the original root and parent grants.
    root_envelope.github_repository_id := source_repository_id;
    parent_envelope.github_repository_id := source_repository_id;
  end if;
  if internal.factory_workflow_delegated_scope_is_subset(child_grant, root_envelope, child_definition, root_definition) is not true
    or internal.factory_workflow_delegated_scope_is_subset(child_grant, parent_envelope, child_definition, parent_definition) is not true
    or (target_node ? 'grantId' and not exists (
      select 1 from jsonb_array_elements(plan->'grants') declared
      where (declared->>'id', declared->'version') =
        (coalesce(secondary_writer.grant_id, root_grant.id)::text,
          to_jsonb(coalesce(secondary_writer.grant_version, root_grant.version)))
        and declared->>'id' = target_node->>'grantId'
    )) then
    raise exception 'The frozen child profile exceeds inherited execution authority.' using errcode = '42501';
  end if;
  perform internal.lock_definition_credential_binding(p_workspace_id, p_factory_id, child_definition,
    child_grant.id, child_grant.service_principal_id);

  actor := row(p_workspace_id, p_factory_id, null, child_grant.service_principal_id, null,
    child_grant.id, child_grant.version, source_repository_id, null)::internal.session_mutation_actor;
  select * into strict child from internal.create_attributed_session_from_profile(
    p_workspace_id, null, p_title, p_prompt_md, child_definition#>>'{agent,provider}', child_definition#>>'{agent,model}',
    null, null, source_repository_id, null, null, actor, (child_definition#>>'{implementationAgent,agentId}')::uuid,
    child_profile.canonical_digest, child_profile.id);
  select session.* into strict child_session from public.sessions session where session.id = child.session_id;
  actual_child_definition := internal.pinned_session_execution_definition(child_session);
  -- A stage-scoped child runs each selected stage on that stage's routing, so
  -- every selected stage must keep the exact frozen profile.
  if actual_child_definition is distinct from child_definition or exists (
    select 1 from public.session_factory_admission_inputs admission
    cross join unnest(admission.selected_stage_ids) selected(stage_id)
    where (admission.workspace_id, admission.factory_id, admission.session_id) =
        (child_session.workspace_id, child_session.factory_id, child_session.id)
      and admission.routing_scope = 'stage'
      and internal.pinned_session_execution_definition(child_session, selected.stage_id) is distinct from child_definition
  ) then
    raise exception 'The admitted child must retain the exact frozen execution profile.' using errcode = 'PT422';
  end if;

  insert into internal.factory_workflow_delegations (
    child_session_id, workspace_id, factory_id, root_session_id, parent_session_id, target_occurrence_id,
    source_route_occurrence_id, source_route_decision_id, source_transition_id, source_checkpoint_run_id, source_branch_slot_id,
    child_definition_revision_id, child_definition_digest, child_job_id, child_run_id,
    title_sha256, prompt_sha256, recorded_generation
  ) values (
    child.session_id, p_workspace_id, p_factory_id, p_root_session_id, parent.id, p_target_occurrence_id,
    p_source_route_occurrence_id, p_source_route_decision_id, p_source_transition_id, p_source_checkpoint_run_id, p_source_branch_slot_id,
    child_profile.id, child_profile.canonical_digest, child.job_id, child.run_id,
    intent_title_hash, intent_prompt_hash, execution.generation
  );
  perform internal.prepare_session_job_git_input(child.job_id);
  if not internal.reserve_factory_workflow_attempt(execution, child.session_id, child.job_id, 1) then
    raise exception 'The workflow root has no remaining child attempt capacity.'
      using errcode = 'PT409', detail = 'workflow_child_attempt_limit';
  end if;
  return query select child.session_id::uuid, child.job_id::uuid, child.run_id::uuid, true;
end;
$function$;

-- Overrides writer ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_session_command_with_routing_override(target_workspace_id uuid, creator_member_id uuid, target_request_id uuid, target_request_hash text, expected_factory_definition_digest text, session_title text, session_prompt_md text, agent_model_provider text, agent_model_name text, session_attachment_ids uuid[], p_routing_override jsonb, session_linear_issue_id text DEFAULT NULL::text, session_linear_issue_url text DEFAULT NULL::text, session_github_repository_id uuid DEFAULT NULL::uuid, selected_pipeline_id uuid DEFAULT NULL::uuid, selected_stage_ids uuid[] DEFAULT NULL::uuid[], source_session_id uuid DEFAULT NULL::uuid, target_factory_id uuid DEFAULT NULL::uuid, draft_specification boolean DEFAULT false)
 RETURNS TABLE(session_id uuid, session_number integer, workspace_slug text, job_id uuid, run_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actual_factory_id uuid;
  prior public.session_factory_routing_overrides;
  accepted record;
  owner public.sessions;
  admission public.session_factory_admission_inputs;
  reviewed public.factory_routing_activations;
  canary public.factory_routing_canaries;
  reserved_session_id uuid;
  expected_activation bigint;
  selected_rule_id uuid;
  selected_target text := p_routing_override->>'target';
  override_reason text := btrim(p_routing_override->>'reason', E' \t\r\n');
  workflow jsonb;
  rule jsonb;
  configuration jsonb;
  checked record;
  execution jsonb;
  selected_stage_id uuid;
  stage_decision public.session_factory_stage_routing_decisions;
  admitted boolean;
  routed_decision jsonb;
  routed_canary_id uuid;
  routed_canary_eligible boolean;
begin
  perform internal.assert_checkpoint_publication_service();
  if jsonb_typeof(p_routing_override) is distinct from 'object'
    or jsonb_typeof(p_routing_override->'expectedActivationNumber') is distinct from 'number'
    or not coalesce(pg_input_is_valid(p_routing_override->>'expectedActivationNumber', 'bigint'), false)
    or not coalesce(pg_input_is_valid(p_routing_override->>'ruleId', 'uuid'), false)
    or not coalesce(selected_target in ('primary', 'rule_fallback'), false)
    or jsonb_typeof(p_routing_override->'reason') is distinct from 'string'
    or not coalesce(length(override_reason) between 1 and 500, false)
    or (select count(*) from jsonb_object_keys(p_routing_override)) <> (case when p_routing_override ? 'stageId' then 5 else 4 end)
    or (p_routing_override ? 'stageId' and not coalesce(jsonb_typeof(p_routing_override->'stageId') = 'string'
      and pg_input_is_valid(p_routing_override->>'stageId', 'uuid'), false)) then
    raise exception 'Select a reviewed task route and provide an override reason.' using errcode = '22023';
  end if;
  expected_activation := (p_routing_override->>'expectedActivationNumber')::bigint;
  selected_rule_id := (p_routing_override->>'ruleId')::uuid;
  -- A stage-scoped (version 2) policy routes each stage: its override names one routed stage.
  selected_stage_id := (p_routing_override->>'stageId')::uuid;
  if expected_activation <= 0 then
    raise exception 'A reviewed activation is required for a routing override.' using errcode = '22023';
  end if;
  if source_session_id is not null or draft_specification is distinct from false then
    raise exception 'A routing override requires a new task without a draft specification.' using errcode = '22023';
  end if;

  perform internal.assert_workspace_accepts_work(target_workspace_id);
  select factory.id into actual_factory_id from public.factories factory
  where factory.workspace_id = target_workspace_id
    and case when target_factory_id is null then factory.is_default else factory.id = target_factory_id end;
  if not found then raise exception 'The active factory changed.' using errcode = 'P0003'; end if;
  perform internal.assert_session_mutation_human_access(target_workspace_id, actual_factory_id, creator_member_id);
  perform internal.lock_session_mutation_key(target_workspace_id, actual_factory_id, 'create', target_request_id);
  select * into accepted from public.find_session_creation_command(target_workspace_id, creator_member_id,
    target_request_id, target_request_hash, actual_factory_id, source_session_id, draft_specification);
  if found then
    select * into prior from public.session_factory_routing_overrides stored
    where (stored.workspace_id, stored.factory_id, stored.session_id) =
      (target_workspace_id, actual_factory_id, accepted.session_id)
      and stored.stage_id is not distinct from selected_stage_id;
    if not found or (prior.activation_number, prior.rule_id, prior.target, prior.actor_member_id, prior.reason) is distinct from
      (expected_activation, selected_rule_id, selected_target, creator_member_id, override_reason) then
      raise exception 'This creation request was already used for different routing input.' using errcode = 'P0005';
    end if;
    return query select accepted.session_id, accepted.session_number, accepted.workspace_slug, accepted.job_id, accepted.run_id;
    return;
  end if;
  perform 1 from public.workspace_members member
  where (member.workspace_id, member.id) = (target_workspace_id, creator_member_id)
    and member.kind = 'human' and member.is_active and member.role in ('owner', 'admin') for share;
  if not found then raise exception 'An active workspace manager must authorize a routing override.' using errcode = '42501'; end if;
  if exists (select 1 from internal.session_mutation_receipts receipt
    where (receipt.workspace_id, receipt.factory_id, receipt.operation, receipt.request_id) =
      (target_workspace_id, actual_factory_id, 'create', target_request_id)) then
    raise exception 'This creation request was already used for different routing input.' using errcode = 'P0005';
  end if;
  select review.* into reviewed from public.factory_routing_activations review
  where (review.workspace_id, review.factory_id, review.activation_number, review.draft_digest) =
    (target_workspace_id, actual_factory_id, expected_activation, expected_factory_definition_digest)
    and review.activation_number = (select max(activation.activation_number) from public.factory_definition_activations activation
      where (activation.workspace_id, activation.factory_id) = (target_workspace_id, actual_factory_id));
  if not found then raise exception 'The reviewed routing activation changed. Reload before retrying.' using errcode = 'PT409'; end if;

  -- Match the requested option against the original workflow even when the
  -- session will be assigned a different execution profile for the control.
  select revision.definition_json::jsonb into strict workflow
  from public.factory_definition_revisions revision
  where (revision.workspace_id, revision.factory_id, revision.id, revision.canonical_digest) =
    (reviewed.workspace_id, reviewed.factory_id, reviewed.revision_id, reviewed.draft_digest);
  if workflow#>'{modelRouting,version}' = '2'::jsonb and selected_stage_id is null then
    raise exception 'Select the routed stage this override applies to.' using errcode = '22023';
  elsif workflow#>'{modelRouting,version}' is distinct from '2'::jsonb and selected_stage_id is not null then
    raise exception 'A session-wide routing override cannot select a stage.' using errcode = '22023';
  end if;
  select entry.value into rule from jsonb_array_elements(workflow#>'{modelRouting,rules}') entry(value)
  where entry.value->>'id' = selected_rule_id::text;
  configuration := case selected_target when 'primary' then rule->'configuration' else rule#>'{onUnavailable,configuration}' end;
  if configuration is null or not reviewed.reviewed_targets @> jsonb_build_array(jsonb_build_object(
    'ruleId', selected_rule_id, 'target', selected_target, 'configuration', configuration)) then
    raise exception 'The routing override is outside the reviewed choices for this task.' using errcode = 'PT422';
  end if;

  select * into canary from public.factory_routing_canaries designation
  where (designation.workspace_id, designation.factory_id, designation.activation_number, designation.candidate_revision_id) =
    (reviewed.workspace_id, reviewed.factory_id, reviewed.activation_number, reviewed.revision_id);
  if found then
    if rule->>'taskClassId' is distinct from canary.task_class_id::text then
      raise exception 'The reviewed routing rule does not apply to the admitted task class.' using errcode = 'PT422';
    end if;
    insert into internal.factory_routing_canary_override_requests(transaction_id, request_id, workspace_id, factory_id,
      canary_id, activation_number, revision_id, actor_member_id, rule_id, task_class_id)
    values (pg_current_xact_id(), target_request_id, target_workspace_id, actual_factory_id,
      canary.id, expected_activation, reviewed.revision_id, creator_member_id, selected_rule_id, canary.task_class_id);
  end if;
  select * into strict accepted from public.create_session_command_once(
    target_workspace_id, creator_member_id, target_request_id, target_request_hash, expected_factory_definition_digest,
    session_title, session_prompt_md, agent_model_provider, agent_model_name, session_attachment_ids,
    session_linear_issue_id, session_linear_issue_url, session_github_repository_id, selected_pipeline_id,
    selected_stage_ids, source_session_id, actual_factory_id, draft_specification
  );
  if canary.id is not null then
    delete from internal.factory_routing_canary_override_requests pending
    where (pending.transaction_id, pending.request_id) = (pg_current_xact_id(), target_request_id)
    returning pending.session_id into reserved_session_id;
    if not found or reserved_session_id is distinct from accepted.session_id then
      raise exception 'The routing override does not match the admitted canary task.' using errcode = 'PT422';
    end if;
  end if;
  select * into strict owner from public.sessions session
  where (session.workspace_id, session.factory_id, session.id) = (target_workspace_id, actual_factory_id, accepted.session_id);
  select * into admission from public.session_factory_admission_inputs receipt
  where (receipt.workspace_id, receipt.factory_id, receipt.session_id, receipt.activation_number, receipt.definition_revision_id) =
    (owner.workspace_id, owner.factory_id, owner.id, expected_activation, reviewed.revision_id)
    and receipt.invoking_actor_member_id = creator_member_id
    and receipt.invoking_actor_service_principal_id is null;
  admitted := found;
  routed_decision := admission.routing_decision;
  routed_canary_id := admission.routing_canary_id;
  routed_canary_eligible := admission.routing_canary_eligible;
  if admitted and admission.routing_scope = 'stage' then
    -- Stage scope: the selected stage's decision carries the receipt and the assignment.
    select * into stage_decision from public.session_factory_stage_routing_decisions decision
    where (decision.session_id, decision.workspace_id, decision.factory_id, decision.activation_number, decision.stage_id) =
      (admission.session_id, admission.workspace_id, admission.factory_id, admission.activation_number, selected_stage_id);
    routed_decision := stage_decision.decision;
    routed_canary_id := stage_decision.canary_id;
    routed_canary_eligible := stage_decision.canary_eligible;
    -- Version 1 refuses an escalated task even with an override. A stage that
    -- escalated is refused the same way, with its recorded reason.
    if routed_decision->>'ruleId' = selected_rule_id::text
      and routed_decision->>'disposition' is distinct from 'selected'
      and routed_canary_eligible is distinct from true then
      raise exception 'The reviewed routing policy escalated this task (%)',
        coalesce(routed_decision->>'reason', 'invalid_policy') using errcode = 'PT422';
    end if;
  end if;
  if not admitted or routed_decision->>'ruleId' is distinct from selected_rule_id::text
    or (routed_canary_id is null and routed_decision->>'mode' is distinct from 'active')
    or (routed_canary_id is not null and routed_canary_eligible is distinct from true) then
    raise exception 'The reviewed routing rule does not apply to the admitted task class.' using errcode = 'PT422';
  end if;
  select * into checked from internal.check_factory_model_routing_target(admission, owner, configuration, rule->'constraints',
    stage_decision.stage_slug);
  if checked.reason is not null or checked.benchmark_candidate_key is null then
    raise exception 'The reviewed override target is unavailable (%)', coalesce(checked.reason,'configuration_unavailable')
      using errcode = 'PT422';
  end if;
  execution := internal.make_factory_routing_execution(admission, workflow, configuration, checked.benchmark_candidate_key);
  insert into public.session_factory_routing_overrides(session_id, workspace_id, factory_id, activation_number,
    rule_id, target, actor_member_id, reason, routing_execution, stage_id)
  values (owner.id, owner.workspace_id, owner.factory_id, expected_activation,
    selected_rule_id, selected_target, creator_member_id, override_reason, execution, selected_stage_id);
  -- The shared creation transaction has yet to release this job to a worker.
  -- A later stage's override applies when that stage is queued.
  if selected_stage_id is null or selected_stage_id = admission.selected_stage_ids[1] then
    update public.agent_runs run
    set model_provider = configuration->>'harness', model_name = execution->>'modelName'
    where (run.workspace_id, run.session_id, run.id, run.agent_job_id, run.status) =
      (owner.workspace_id, owner.id, accepted.run_id, accepted.job_id, 'queued')
      and run.attempt_count is null;
    if not found then raise exception 'A routing override requires an unstarted task.' using errcode = 'PT409'; end if;
  end if;
  return query select accepted.session_id, accepted.session_number, accepted.workspace_slug, accepted.job_id, accepted.run_id;
end;
$function$;

-- Stage ids ----------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION internal.validate_factory_stage_routing_decision()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if not exists (
    select 1 from public.session_factory_admission_inputs admission
    join public.factory_definition_revisions revision
      on (revision.workspace_id, revision.factory_id, revision.id, revision.canonical_digest) =
         (admission.workspace_id, admission.factory_id, admission.definition_revision_id, admission.definition_digest)
    where (admission.session_id, admission.workspace_id, admission.factory_id, admission.activation_number) =
        (new.session_id, new.workspace_id, new.factory_id, new.activation_number)
      and admission.routing_scope = 'stage'
      and admission.selected_stage_ids[new.stage_position] = new.stage_id
      and exists (
        select 1 from jsonb_array_elements(case when jsonb_typeof(revision.definition_json::jsonb->'stages') = 'array'
          then revision.definition_json::jsonb->'stages' else '[]'::jsonb end) stage(value)
        -- Compared as uuids: a pinned id in any spelling the uuid type accepts
        -- matches, and a malformed id never raises a cast error.
        where case when pg_input_is_valid(stage.value->>'id', 'uuid') then (stage.value->>'id')::uuid end = new.stage_id
          and stage.value->>'slug' = new.stage_slug)
  ) then
    raise exception 'A stage routing decision must name a selected stage of its stage-scoped admission by position and pinned slug.'
      using errcode = '23514';
  end if;
  return null;
end;
$function$;

-- The baseline execution of a stage outside the canary. The comparison does
-- not include that stage, so a stage the baseline activation does not route
-- runs unrouted instead of refusing the session.
create function internal.make_factory_routing_canary_ineligible_baseline(
  canary public.factory_routing_canaries, admission public.session_factory_admission_inputs,
  owner public.sessions, workflow jsonb, task_class_slug text,
  out routed boolean, out execution jsonb
) language plpgsql set search_path = '' as $$
declare
  reviewed public.factory_routing_activations;
  decision jsonb;
begin
  select * into reviewed from public.factory_routing_activations activation
  where (activation.workspace_id, activation.factory_id, activation.activation_number, activation.revision_id) =
    (canary.workspace_id, canary.factory_id, canary.baseline_activation_number, canary.baseline_revision_id);
  if not found then
    -- A baseline without reviewed routing keeps the base profile, as for the canary stage.
    routed := true;
    execution := internal.make_factory_routing_canary_baseline(canary, admission, owner, workflow, task_class_slug);
    return;
  end if;
  select internal.resolve_factory_model_routing_policy(revision.definition_json::jsonb->'modelRouting',
    admission, owner, task_class_slug) into strict decision
  from public.factory_definition_revisions revision
  where (revision.workspace_id, revision.factory_id, revision.id, revision.canonical_digest) =
    (reviewed.workspace_id, reviewed.factory_id, reviewed.revision_id, reviewed.draft_digest);
  routed := decision->>'disposition' is not distinct from 'selected'
    and reviewed.reviewed_targets @> jsonb_build_array(jsonb_build_object(
      'ruleId', decision->'ruleId', 'target', decision->'source', 'configuration', decision->'configuration'));
  if routed then
    execution := internal.make_factory_routing_execution(admission, workflow,
      decision->'configuration', decision->>'benchmarkCandidateKey');
  end if;
end;
$$;
revoke all on function internal.make_factory_routing_canary_ineligible_baseline(
  public.factory_routing_canaries, public.session_factory_admission_inputs, public.sessions, jsonb, text
) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION internal.pin_session_stage_routing_decisions()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  owner public.sessions;
  definition jsonb;
  reviewed public.factory_routing_activations;
  is_reviewed boolean;
  canary public.factory_routing_canaries;
  routed_stage_id uuid;
  routed_position bigint;
  routed_slug text;
  decision jsonb;
  execution jsonb;
  arm text;
  baseline_routed boolean;
  eligible boolean;
  bucket integer;
  baseline jsonb;
  has_override_request boolean;
  eligible_stage_id uuid;
  decisions jsonb := '[]'::jsonb;
begin
  select session.* into owner from public.sessions session
  where (session.id, session.workspace_id, session.factory_id, session.factory_definition_revision_id) =
    (new.session_id, new.workspace_id, new.factory_id, new.definition_revision_id)
    and session.execution_purpose = 'production' and session.execute_pinned_definition;
  if not found then
    raise exception 'A stage-scoped routing admission requires its pinned production session.' using errcode = '55000';
  end if;
  definition := internal.pinned_session_execution_definition(owner);
  if definition#>'{modelRouting,version}' is distinct from '2'::jsonb then
    raise exception 'A stage-scoped routing admission requires a version 2 routing policy.' using errcode = '55000';
  end if;
  if definition#>>'{modelRouting,onUnmatched,kind}' is distinct from 'escalate' then
    raise exception 'A version 2 routing policy must escalate unmatched stages.' using errcode = 'PT422';
  end if;
  select * into reviewed from public.factory_routing_activations activation
  where (activation.workspace_id, activation.factory_id, activation.activation_number, activation.revision_id, activation.draft_digest) =
    (new.workspace_id, new.factory_id, new.activation_number, new.definition_revision_id, new.definition_digest);
  is_reviewed := found;
  if is_reviewed then
    select * into canary from public.factory_routing_canaries designation
    where (designation.workspace_id, designation.factory_id, designation.activation_number, designation.candidate_revision_id) =
      (new.workspace_id, new.factory_id, new.activation_number, new.definition_revision_id);
  end if;

  for routed_stage_id, routed_position in
    select selected.stage_id, selected.position
    from unnest(new.selected_stage_ids) with ordinality selected(stage_id, position)
    order by selected.position
  loop
    routed_slug := null;
    select stage.value->>'slug' into routed_slug
    from jsonb_array_elements(definition->'stages') stage(value)
    -- Compared as uuids, as internal.validate_factory_stage_routing_decision does.
    where case when pg_input_is_valid(stage.value->>'id', 'uuid') then (stage.value->>'id')::uuid end = routed_stage_id;
    decision := internal.resolve_factory_model_routing(new, owner, routed_slug);
    -- No class, no rule, or an ambiguous match: the stage is not routed.
    if decision->>'ruleId' is null then continue; end if;
    execution := null;
    arm := null;
    eligible := null;
    bucket := null;
    baseline := null;
    has_override_request := false;
    if is_reviewed then
      if canary.id is not null then
        eligible := routed_slug is not distinct from canary.task_class_slug
          and decision->>'taskClassId' is not distinct from canary.task_class_id::text;
        if eligible then
          if eligible_stage_id is not null then
            raise exception 'Only one stage of a session can be canary-eligible.' using errcode = 'PT422';
          end if;
          eligible_stage_id := routed_stage_id;
          bucket := internal.factory_routing_canary_bucket(canary, new.session_id);
          update internal.factory_routing_canary_override_requests pending set session_id = new.session_id
          where (pending.transaction_id, pending.workspace_id, pending.factory_id, pending.canary_id,
            pending.activation_number, pending.revision_id, pending.actor_member_id, pending.rule_id::text, pending.task_class_id)
            = (pg_current_xact_id(), new.workspace_id, new.factory_id, canary.id, new.activation_number, new.definition_revision_id,
              new.invoking_actor_member_id, decision->>'ruleId', canary.task_class_id)
            and pending.session_id is null and new.invoking_actor_service_principal_id is null;
          has_override_request := found;
        elsif decision->>'disposition' is distinct from 'selected' then
          -- An ineligible stage this policy cannot route stays unrouted.
          continue;
        end if;
        arm := case when bucket < canary.candidate_bps then 'candidate' else 'baseline' end;
        if arm = 'baseline' and not has_override_request then
          if eligible then
            baseline := internal.make_factory_routing_canary_baseline(canary, new, owner, definition, routed_slug);
          else
            select outcome.routed, outcome.execution into baseline_routed, baseline
            from internal.make_factory_routing_canary_ineligible_baseline(canary, new, owner, definition, routed_slug) outcome;
            -- The baseline activation does not route this stage: it stays unrouted.
            if not baseline_routed then continue; end if;
          end if;
        end if;
      end if;
      if arm is distinct from 'baseline' then
        if decision->>'disposition' is distinct from 'selected' then
          if arm = 'candidate' then
            raise exception 'The reviewed routing policy escalated this task (%)', coalesce(decision->>'reason', 'invalid_policy')
              using errcode = 'PT422';
          end if;
          -- Not applied: the row keeps the escalation and its reason in shadow
          -- mode with no execution, and the stage runs unrouted.
        else
          if not reviewed.reviewed_targets @> jsonb_build_array(jsonb_build_object(
              'ruleId', decision->'ruleId', 'target', decision->'source', 'configuration', decision->'configuration')) then
            raise exception 'The reviewed routing policy escalated this task (%)', coalesce(decision->>'reason', 'invalid_policy')
              using errcode = 'PT422';
          end if;
          execution := internal.make_factory_routing_execution(new, definition,
            decision->'configuration', decision->>'benchmarkCandidateKey');
          decision := jsonb_set(decision, '{mode}', '"active"');
        end if;
      end if;
    end if;
    decisions := decisions || jsonb_build_array(jsonb_build_object('stageId', routed_stage_id,
      'stagePosition', routed_position, 'stageSlug', routed_slug, 'decision', decision, 'execution', execution,
      'canaryId', case when arm is not null then canary.id end, 'canaryArm', arm, 'canaryEligible', eligible,
      'canaryBucket', bucket, 'canaryBaselineExecution', baseline));
  end loop;

  insert into public.session_factory_stage_routing_decisions(session_id, stage_id, workspace_id, factory_id,
    activation_number, stage_position, stage_slug, decision, execution, canary_id, canary_arm, canary_eligible,
    canary_bucket, canary_baseline_execution)
  select new.session_id, routed."stageId", new.workspace_id, new.factory_id, new.activation_number,
    routed."stagePosition", routed."stageSlug", routed.decision, routed.execution, routed."canaryId",
    routed."canaryArm", routed."canaryEligible", routed."canaryBucket", routed."canaryBaselineExecution"
  from jsonb_to_recordset(decisions) routed("stageId" uuid, "stagePosition" integer, "stageSlug" text, decision jsonb,
    execution jsonb, "canaryId" uuid, "canaryArm" text, "canaryEligible" boolean, "canaryBucket" integer,
    "canaryBaselineExecution" jsonb);
  return null;
end;
$function$;

-- Frontier -----------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION internal.factory_benchmark_frontier(p_workspace_id uuid, p_factory_id uuid, p_experiment_id uuid, p_actor_user_id uuid, p_scorer_revision_id uuid, p_after_candidate_key text, p_limit integer, p_quality_floor_bps integer, p_min_resolved_trials integer, p_stage_slug text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
declare
  experiment public.factory_benchmark_experiments;
  scorer_revision uuid;
  cursor_position integer;
  payload jsonb;
begin
  perform internal.assert_checkpoint_publication_service();
  if internal.factory_benchmark_comparison_manager(p_workspace_id,p_factory_id,p_actor_user_id) is null then
    raise exception 'Benchmark frontier is unavailable.' using errcode = '42501';
  end if;
  if not coalesce(p_limit between 1 and 100,false) or not coalesce(p_quality_floor_bps between 0 and 10000,false)
    or not coalesce(p_min_resolved_trials between 2 and 10000,false)
  then raise exception 'Invalid benchmark frontier policy or page.' using errcode = '22023'; end if;
  select * into experiment from public.factory_benchmark_experiments frozen
  where (frozen.workspace_id,frozen.factory_id,frozen.id) = (p_workspace_id,p_factory_id,p_experiment_id);
  if not found then raise exception 'Benchmark comparison is unavailable.' using errcode = 'P0002'; end if;
  if p_after_candidate_key is not null then
    select candidate.comparison_position into cursor_position from public.factory_benchmark_experiment_candidates candidate
    where (candidate.workspace_id,candidate.factory_id,candidate.experiment_id,candidate.candidate_key) =
      (p_workspace_id,p_factory_id,p_experiment_id,p_after_candidate_key);
    if not found then raise exception 'Invalid benchmark frontier cursor.' using errcode = '22023'; end if;
  end if;
  select selected.scorer_revision_id into scorer_revision from public.factory_benchmark_evaluation_dimensions selected
  where (selected.workspace_id,selected.factory_id,selected.experiment_id) = (p_workspace_id,p_factory_id,p_experiment_id)
    and (p_scorer_revision_id is null or selected.scorer_revision_id = p_scorer_revision_id)
  order by selected.scorer_revision_id limit 1;
  if p_scorer_revision_id is not null and scorer_revision is null then
    raise exception 'The scorer revision does not belong to this comparison.' using errcode = '22023';
  end if;

  with cells as materialized (
    select fact.*,fact.verdict is not null or fact.known_nonpass as resolved
    from internal.factory_benchmark_frontier_trial_facts(p_workspace_id,p_factory_id,p_experiment_id,scorer_revision) fact
    where p_stage_slug is null
      or internal.factory_benchmark_task_revision_stage_slug(p_workspace_id,p_factory_id,fact.task_revision_id) = p_stage_slug
  ), scope_slots as materialized (
    select distinct cell.task_revision_id,cell.repetition,cell.seed,cell.timeout_ms from cells cell where cell.eligibility = 'eligible'
  ), scope_counts as (
    select count(*) as slot_count,count(distinct task_revision_id) as tasks from scope_slots
  ), repetition_scope as (
    -- Freeze gives each repetition the same task revisions and timeout. An
    -- asymmetric historical repetition cannot sample a smaller or different set.
    select slot.repetition,count(*) as slot_count from scope_slots slot cross join scope_counts frozen
    group by slot.repetition,frozen.tasks
    having count(*) = frozen.tasks and count(distinct slot.task_revision_id) = frozen.tasks
      and min(slot.timeout_ms) = experiment.timeout_ms and max(slot.timeout_ms) = experiment.timeout_ms
  ), repetitions as (
    select cell.candidate_key,cell.repetition,
      count(*) filter (where cell.verdict = 'pass') as passes,
      count(*) filter (where cell.resolved) as resolved,
      count(*) filter (where cell.comparable and cell.cost_state in ('measured','priced')) as measured,
      sum(cell.cost_usd) as measured_usd
    from cells cell where cell.eligibility = 'eligible' group by cell.candidate_key,cell.repetition
  ), repeated as (
    select observed.candidate_key,
      count(*) filter (where observed.resolved = frozen.slot_count) as quality_repetitions,
      count(*) filter (where observed.measured = frozen.slot_count) as cost_repetitions,
      min(observed.passes::numeric * 10000 / frozen.slot_count) filter (where observed.resolved = frozen.slot_count) as min_pass_rate,
      max(observed.passes::numeric * 10000 / frozen.slot_count) filter (where observed.resolved = frozen.slot_count) as max_pass_rate,
      min(observed.measured_usd / frozen.slot_count) filter (where observed.measured = frozen.slot_count) as min_mean_usd,
      max(observed.measured_usd / frozen.slot_count) filter (where observed.measured = frozen.slot_count) as max_mean_usd
    from repetitions observed join repetition_scope frozen using (repetition) group by observed.candidate_key
  ), counts as (
    select cell.candidate_key,count(*) as planned,count(*) filter (where cell.eligibility = 'eligible') as eligible,
      count(*) filter (where cell.eligibility <> 'eligible') as excluded,count(*) filter (where cell.started) as started,
      count(*) filter (where cell.disposition in ('succeeded','failed','timed_out','canceled','unavailable')) as terminal,
      count(*) filter (where cell.comparable) as comparable,count(*) filter (where cell.resolved) as resolved,
      count(*) filter (where cell.verdict is not null) as scored,count(*) filter (where cell.verdict = 'pass') as pass,
      count(*) filter (where cell.verdict = 'fail') as fail,count(*) filter (where cell.known_nonpass) as nonpass,
      count(*) filter (where cell.verdict is not null and cell.judge_signature is null) as unverified_profiles,
      count(distinct cell.judge_signature) as profile_count,max(cell.judge_signature) as judge_signature,
      sum(cell.measured_usd) as measured_usd,sum(cell.estimated_usd) as estimated_usd,
      sum(cell.priced_usd) as priced_usd,sum(cell.cost_usd) as known_usd,
      count(*) filter (where cell.eligibility = 'eligible' and cell.cost_state = 'measured') as measured_trials,
      count(*) filter (where cell.eligibility = 'eligible' and cell.cost_state = 'priced') as priced_trials,
      count(*) filter (where cell.eligibility = 'eligible' and cell.cost_state = 'estimated') as estimated_trials,
      count(*) filter (where cell.eligibility = 'eligible' and cell.cost_state = 'unavailable') as unavailable_trials,
      count(*) filter (where cell.eligibility = 'eligible' and cell.cost_state = 'pending') as pending_trials,
      count(*) filter (where cell.eligibility = 'eligible' and cell.cost_state = 'never_started') as never_started_trials
    from cells cell group by cell.candidate_key
  ), model_identities as (
    -- A provider-unpinned candidate is comparable only while its resolved
    -- eligible trials reported one model identity between them.
    select candidate.candidate_key,
      count(distinct reported.identity_key) as identity_count,
      count(distinct cell.trial_id) as resolved_trials,
      count(distinct cell.trial_id) filter (where reported.identity_key is null) as unidentified
    from public.factory_benchmark_experiment_candidates candidate
    left join cells cell on cell.candidate_key = candidate.candidate_key
      and cell.eligibility = 'eligible' and cell.resolved
    left join lateral internal.factory_benchmark_trial_identity_keys(cell.trial_id) reported(identity_key) on true
    where (candidate.workspace_id,candidate.factory_id,candidate.experiment_id) = (p_workspace_id,p_factory_id,p_experiment_id)
      and internal.benchmark_inference_model_key_pinning(candidate.canonical_model_key) = 'provider-unpinned'
    group by candidate.candidate_key
  ), candidates as materialized (
    select candidate.comparison_position as position,candidate.harness,candidate.model,candidate.worker_runtime,
      candidate.canonical_model_key,candidate.price_revision_id,observed.*,frozen.slot_count,
      frozen.slot_count > 0 and observed.comparable = frozen.slot_count and observed.resolved = frozen.slot_count
        and observed.unverified_profiles = 0 as judge_coverage_complete,
      case when frozen.slot_count > 0 and observed.comparable = frozen.slot_count and observed.resolved = frozen.slot_count
        and observed.measured_trials + observed.priced_trials = frozen.slot_count
        then observed.known_usd / frozen.slot_count end as mean_usd,
      coalesce(spread.quality_repetitions,0) as quality_repetitions,coalesce(spread.cost_repetitions,0) as cost_repetitions,
      spread.min_pass_rate,spread.max_pass_rate,spread.min_mean_usd,spread.max_mean_usd,
      identity.candidate_key is not null as provider_unpinned,identity.identity_count,identity.resolved_trials,
      identity.unidentified,
      array_remove(array[
        case when scorer_revision is null then 'no_scorer' end,
        case when frozen.slot_count = 0 then 'no_eligible_trials' end,
        case when observed.comparable <> frozen.slot_count then 'incomplete_execution' end,
        case when observed.resolved <> frozen.slot_count then 'incomplete_quality' end,
        case when observed.unverified_profiles > 0 then 'unverified_judge_profile' end,
        case when observed.profile_count > 1 then 'mixed_judge_profile' end,
        case when observed.resolved < p_min_resolved_trials then 'insufficient_samples' end,
        case when frozen.slot_count > 0 and (observed.unavailable_trials + observed.pending_trials + observed.never_started_trials > 0
          or (observed.measured_trials + observed.priced_trials = frozen.slot_count and observed.known_usd is null))
          then 'unavailable_cost' end,
        case when observed.estimated_trials > 0 then 'estimated_cost' end,
        case when observed.resolved = frozen.slot_count and observed.resolved > 0
          and observed.pass * 10000 < frozen.slot_count * p_quality_floor_bps then 'below_quality_floor' end,
        case when identity.identity_count > 1 or identity.unidentified > 0 then 'model_identity_changed' end
      ],null) as reasons
    from public.factory_benchmark_experiment_candidates candidate
    join counts observed on observed.candidate_key = candidate.candidate_key
    left join repeated spread on spread.candidate_key = candidate.candidate_key
    left join model_identities identity on identity.candidate_key = candidate.candidate_key
    cross join scope_counts frozen
    where (candidate.workspace_id,candidate.factory_id,candidate.experiment_id) = (p_workspace_id,p_factory_id,p_experiment_id)
  ), judge_scope as (
    -- A user's floor or missing price cannot change whether complete results used comparable judges.
    select coalesce(bool_or(candidate.profile_count > 1),false)
      or count(distinct candidate.judge_signature) > 1 as mixed
    from candidates candidate where candidate.judge_coverage_complete
  ), decisions as materialized (
    select candidate.*,case when calibration.mixed and candidate.judge_coverage_complete
        and not ('mixed_judge_profile' = any(candidate.reasons))
      then candidate.reasons || array['mixed_judge_profile'] else candidate.reasons end as exclusions
    from candidates candidate cross join judge_scope calibration
  ), rankable as materialized (
    select candidate.* from decisions candidate where cardinality(candidate.exclusions) = 0 and candidate.mean_usd is not null
  ), price_groups as (
    select known_usd,max(pass) as best_here from rankable group by known_usd
  ), earlier_prices as (
    select known_usd,best_here,max(best_here) over (order by known_usd
      rows between unbounded preceding and 1 preceding) as best_cheaper
    from price_groups
  ), best_by_quality as (
    select distinct on (pass) pass,candidate_key as best_candidate_key from rankable
    order by pass,known_usd,position nulls last,candidate_key
  ), classifications as materialized (
    select candidate.*,
      case when cardinality(candidate.exclusions) > 0 then 'excluded'
        when dominator.best_candidate_key is not null then 'dominated' else 'frontier' end as standing,
      dominator.best_candidate_key as dominator_key
    from decisions candidate left join earlier_prices price
      on cardinality(candidate.exclusions) = 0 and candidate.known_usd = price.known_usd
    left join best_by_quality dominator on dominator.pass = case
      when price.best_cheaper >= candidate.pass then price.best_cheaper
      when price.best_here > candidate.pass then price.best_here end
  ), winner_group as (
    select standing.known_usd,standing.pass from classifications standing where standing.standing = 'frontier'
    order by standing.known_usd,standing.pass desc limit 1
  ), winners as materialized (
    select standing.* from classifications standing join winner_group cheapest using (known_usd,pass)
    where standing.standing = 'frontier'
  ), winner_counts as (
    select count(*) as total,min(mean_usd) as mean_usd,min(pass) as pass,
      coalesce(bool_or(priced_trials > 0),false) as priced from winners
  ), decision as (
    select case
      when scorer_revision is null then 'no_scorer'
      when frozen.slot_count = 0 then 'no_eligible_trials'
      when exists (select 1 from public.factory_benchmark_schedules schedule
        where (schedule.workspace_id,schedule.factory_id,schedule.experiment_id) = (p_workspace_id,p_factory_id,p_experiment_id)
          and schedule.state in ('active','paused'))
        and exists (select 1 from cells cell where cell.eligibility = 'eligible' and cell.open_work) then 'comparison_in_progress'
      when calibration.mixed then 'mixed_judge_profile'
      when best.total = 0 then 'no_eligible_candidate'
      when best.total > 1 then 'equal_measured_cost_quality'
      else 'lowest_measured_cost' end as reason,best.total,best.mean_usd,best.pass,best.priced,frozen.slot_count
    from winner_counts best cross join scope_counts frozen cross join judge_scope calibration
  ), page as materialized (
    select * from classifications candidate
    where p_after_candidate_key is null or (coalesce(candidate.position,2147483647),candidate.candidate_key) >
      (coalesce(cursor_position,2147483647),p_after_candidate_key)
    order by candidate.position nulls last,candidate.candidate_key limit p_limit + 1
  ), visible as materialized (
    select * from page order by position nulls last,candidate_key limit p_limit
  ), boundary as (
    select candidate_key from visible where (select count(*) from page) > p_limit
    order by position desc nulls first,candidate_key desc limit 1
  ), scorer_rows as materialized (
    select revision.id,jsonb_build_object('id',revision.id,'scorerId',scorer.id,'name',scorer.name,'revisionNumber',revision.revision_number) as value
    from public.factory_benchmark_evaluation_dimensions selected
    join public.factory_scorer_revisions revision on (revision.workspace_id,revision.factory_id,revision.id) =
      (selected.workspace_id,selected.factory_id,selected.scorer_revision_id)
    join public.factory_scorers scorer on (scorer.workspace_id,scorer.factory_id,scorer.id) =
      (revision.workspace_id,revision.factory_id,revision.scorer_id)
    where (selected.workspace_id,selected.factory_id,selected.experiment_id) = (p_workspace_id,p_factory_id,p_experiment_id)
  )
  select jsonb_build_object('experimentId',p_experiment_id,'snapshotAt',statement_timestamp(),
    'suite',jsonb_build_object('id',suite.suite_id,'revisionId',suite.id,'revisionNumber',suite.revision_number,'name',suite.name),
    'policy',jsonb_build_object('revision','measured-or-priced-usd-v2','qualityFloorBps',p_quality_floor_bps,
      'minimumResolved',p_min_resolved_trials,'costBasis','execution_plus_selected_judge'),
    'scorer',(select value from scorer_rows where id = scorer_revision),
    'scorers',coalesce((select jsonb_agg(value order by id) from scorer_rows),'[]'::jsonb),
    -- A stage's cohort counts only that stage's trials; the whole comparison
    -- keeps the frozen counts.
    'cohort',jsonb_build_object(
      'plannedTrialCount',case when p_stage_slug is null then experiment.expected_trial_count
        else (select count(*) from cells)::integer end,
      'eligibleTrialCount',case when p_stage_slug is null then experiment.eligible_trial_count
        else (select count(*) from cells cell where cell.eligibility = 'eligible')::integer end,
      'excludedTrialCount',case when p_stage_slug is null then experiment.ineligible_trial_count
        else (select count(*) from cells cell where cell.eligibility <> 'eligible')::integer end,'eligibleSlotCount',frozen.slot_count,'taskRevisionCount',frozen.tasks,
      'repetitions',experiment.repetitions),
    'candidateCount',experiment.candidate_count,'frontierCount',(select count(*) from classifications where standing = 'frontier'),
    'recommendation',jsonb_build_object('status',case outcome.reason when 'lowest_measured_cost' then 'recommended'
        when 'equal_measured_cost_quality' then 'tied' else 'unavailable' end,'reason',outcome.reason,
      'candidates',case when outcome.reason in ('lowest_measured_cost','equal_measured_cost_quality') then coalesce((
        select jsonb_agg(jsonb_build_object('candidateKey',preview.candidate_key,'position',preview.position,
          'plannedHarness',preview.harness,'plannedModel',preview.model) order by preview.position nulls last,preview.candidate_key)
        from (select * from winners order by position nulls last,candidate_key limit 8) preview
      ),'[]'::jsonb) else '[]'::jsonb end,
      'candidateCount',case when outcome.reason in ('lowest_measured_cost','equal_measured_cost_quality') then outcome.total else 0 end,
      'meanCostUsd',case when outcome.reason in ('lowest_measured_cost','equal_measured_cost_quality') then trim_scale(outcome.mean_usd)::text end,
      'passRateBps',case when outcome.reason in ('lowest_measured_cost','equal_measured_cost_quality')
        then floor(outcome.pass::numeric * 10000 / nullif(outcome.slot_count,0))::integer end,
      'costProvenance',case when outcome.reason in ('lowest_measured_cost','equal_measured_cost_quality')
        then case when outcome.priced then 'priced' else 'measured' end end),
    'items',coalesce((select jsonb_agg(jsonb_build_object(
      'candidateKey',item.candidate_key,'position',item.position,'plannedHarness',item.harness,'plannedModel',item.model,
      'plannedRuntime',item.worker_runtime,'canonicalModelKey',item.canonical_model_key,
      'priceRevision',(select jsonb_build_object('id',price.id,'revision',price.revision,'createdAt',price.created_at)
        from public.benchmark_model_price_revisions price
        where (price.workspace_id,price.id) = (p_workspace_id,item.price_revision_id)),
      'counts',jsonb_build_object('planned',item.planned,'eligible',item.eligible,'excluded',item.excluded,
        'started',item.started,'terminal',item.terminal,'comparable',item.comparable,'resolved',item.resolved,
        'scored',item.scored,'pass',item.pass,'fail',item.fail,'nonPassFailure',item.nonpass,'unresolved',item.slot_count-item.resolved),
      'quality',jsonb_build_object('passRateBps',case when item.resolved = item.slot_count
          then floor(item.pass::numeric * 10000 / nullif(item.slot_count,0))::integer end,
        'scoredPassRateBps',floor(item.pass::numeric * 10000 / nullif(item.scored,0))::integer),
      'cost',jsonb_build_object('measuredUsd',trim_scale(item.measured_usd)::text,'estimatedUsd',trim_scale(item.estimated_usd)::text,
        'meanCostUsd',trim_scale(item.mean_usd)::text,'measuredTrials',item.measured_trials,'estimatedTrials',item.estimated_trials,
        'unavailableTrials',item.unavailable_trials,'pendingTrials',item.pending_trials,'neverStartedTrials',item.never_started_trials,
        'pricedUsd',trim_scale(item.priced_usd)::text,'pricedTrials',item.priced_trials,
        'provenance',case when item.mean_usd is null then null when item.priced_trials > 0 then 'priced' else 'measured' end),
      'spread',jsonb_build_object('qualityRepetitions',item.quality_repetitions,'costRepetitions',item.cost_repetitions,
        'minPassRateBps',case when item.quality_repetitions >= 2 then floor(item.min_pass_rate)::integer end,
        'maxPassRateBps',case when item.quality_repetitions >= 2 then floor(item.max_pass_rate)::integer end,
        'minMeanCostUsd',case when item.cost_repetitions >= 2 then trim_scale(item.min_mean_usd)::text end,
        'maxMeanCostUsd',case when item.cost_repetitions >= 2 then trim_scale(item.max_mean_usd)::text end),
      'status',item.standing,'exclusions',item.exclusions,
      'isRecommended',outcome.reason in ('lowest_measured_cost','equal_measured_cost_quality') and winner.candidate_key is not null,
      'dominatedBy',case when rival.candidate_key is not null
        then jsonb_build_object('candidateKey',rival.candidate_key,'position',rival.position,
          'plannedHarness',rival.harness,'plannedModel',rival.model) end)
      -- Only a provider-unpinned candidate carries its identity; a pinned item keeps its earlier shape.
      || case when item.provider_unpinned then jsonb_build_object('modelIdentity',jsonb_build_object(
        'pinning','provider-unpinned','identityCount',item.identity_count,
        'constant',case when item.resolved_trials > 0
          then item.identity_count = 1 and item.unidentified = 0 end)) else '{}'::jsonb end
      order by item.position nulls last,item.candidate_key)
      from visible item left join classifications rival on rival.candidate_key = item.dominator_key
      left join winners winner on winner.candidate_key = item.candidate_key),'[]'::jsonb),
    'nextCursor',(select jsonb_build_object('candidateKey',candidate_key) from boundary)) into payload
  from public.factory_benchmark_suite_revisions suite cross join scope_counts frozen cross join decision outcome
  where (suite.workspace_id,suite.factory_id,suite.id) = (p_workspace_id,p_factory_id,experiment.suite_revision_id);
  return payload;
end;
$function$;
