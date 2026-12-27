-- Migration: routing_evidence_follows_renamed_stage
--
-- Stage-scoped routing matched a stage's benchmark evidence by slug. After a
-- stage was renamed, a draft lost the receipt of its rule and the existing
-- trials, which record the old slug, stopped counting, so the comparison had to
-- be run again for the same stage.
--
-- A trial now belongs to the stage id it was captured from. The slug is still
-- how a routing policy names a stage, so evidence checks translate: the caller
-- that holds the definition states its stages, and a trial's stage reads as the
-- slug that definition gives its id. A trial without a known stage id, or from a
-- stage the definition does not have, keeps the slug it recorded.
--
-- Captured tasks are immutable. New ones record the stage id; existing ones find
-- it through the attempt manifest or run they were captured from.
--
-- No signature changes. Apart from the marked lines, each redefined function is
-- its previous definition.

set lock_timeout = '5s';

-- The stages of a definition, by id and slug. A slug or id used twice names no
-- single stage and is left out. Ids are normalized, because a pinned definition
-- can spell a uuid in another accepted form.
create function internal.factory_definition_stage_slugs(p_definition jsonb)
returns table(stage_id text, slug text)
language sql immutable
set search_path to ''
as $$
  select named.stage_id, named.slug from (
    select stage.stage_id, stage.slug, count(*) over (partition by stage.stage_id) as same_id,
      count(*) over (partition by stage.slug) as same_slug
    from (
      select case when pg_input_is_valid(entry.value->>'id', 'uuid') then (entry.value->>'id')::uuid::text end as stage_id,
        entry.value->>'slug' as slug
      from jsonb_array_elements(case when jsonb_typeof(p_definition->'stages') = 'array'
        then p_definition->'stages' else '[]'::jsonb end) entry(value)
    ) stage
    where stage.stage_id is not null and stage.slug is not null
  ) named where named.same_id = 1 and named.same_slug = 1
$$;
revoke all on function internal.factory_definition_stage_slugs(jsonb) from public;

-- States the definition whose routing evidence the transaction is about to
-- judge. Pass null once it is judged.
create function internal.set_routing_evidence_stages(p_definition jsonb)
returns void
language sql
set search_path to ''
as $$
  select set_config('wallie.routing_evidence_stages', coalesce((
    select jsonb_object_agg(stage.stage_id, stage.slug)::text
    from internal.factory_definition_stage_slugs(p_definition) stage
  ), ''), true)
$$;
revoke all on function internal.set_routing_evidence_stages(jsonb) from public;

-- Whether a task class means the same stage in two definitions. A class that
-- names no stage in one of them, or whose earlier stage is gone, compares slugs.
create function internal.routing_class_keeps_stage(p_previous jsonb, p_previous_slug text, p_next jsonb, p_next_slug text)
returns boolean
language sql immutable
set search_path to ''
as $$
  select coalesce((
    select previous.stage_id = next.stage_id
    from internal.factory_definition_stage_slugs(p_previous) previous
    cross join internal.factory_definition_stage_slugs(p_next) next
    where previous.slug = p_previous_slug and next.slug = p_next_slug
      and exists (select 1 from internal.factory_definition_stage_slugs(p_next) kept
        where kept.stage_id = previous.stage_id)
  ), p_previous_slug = p_next_slug)
$$;
revoke all on function internal.routing_class_keeps_stage(jsonb, text, jsonb, text) from public;

-- The slug of the stage a benchmark task was captured from, in the definition
-- named by internal.set_routing_evidence_stages. A task without a recorded slug
-- belongs to no stage.
CREATE OR REPLACE FUNCTION internal.factory_benchmark_task_revision_stage_slug(p_workspace_id uuid, p_factory_id uuid, p_task_revision_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select case when task.source_provenance->>'stageSlug' is not null then coalesce(
    nullif(current_setting('wallie.routing_evidence_stages', true), '')::jsonb->>coalesce(
      task.source_provenance->>'stageId', manifest.stage_id::text, run.stage_id::text),
    task.source_provenance->>'stageSlug') end
  from public.factory_benchmark_task_revisions revision
  join public.factory_benchmark_tasks task
    on (task.workspace_id, task.factory_id, task.id) = (revision.workspace_id, revision.factory_id, revision.task_id)
  -- Tasks captured before the id was recorded.
  left join public.session_attempt_manifests manifest
    on (manifest.workspace_id, manifest.session_id, manifest.run_id) =
       (task.workspace_id, task.source_session_id, task.source_run_id)
  left join public.agent_runs run
    on (run.workspace_id, run.session_id, run.id) = (task.workspace_id, task.source_session_id, task.source_run_id)
  where (revision.workspace_id, revision.factory_id, revision.id) = (p_workspace_id, p_factory_id, p_task_revision_id);
$function$;

-- Records the captured stage id beside its slug.
CREATE OR REPLACE FUNCTION public.create_factory_benchmark_task(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_source_run_id uuid, p_name text, p_acceptance_criteria text, p_tags text[], p_replay_eligibility text DEFAULT 'unverified'::text, p_eligibility_reason text DEFAULT NULL::text)
 RETURNS factory_benchmark_task_revisions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare task_id uuid; result public.factory_benchmark_task_revisions;
begin
  perform internal.assert_checkpoint_publication_service();
  perform internal.assert_factory_manager(p_workspace_id, p_factory_id, p_actor_user_id);
  perform internal.assert_factory_accepts_work(p_workspace_id, p_factory_id);

  insert into public.factory_benchmark_tasks(
    workspace_id, factory_id, source_run_id, source_session_id, source_provenance, created_by
  )
  select p_workspace_id, p_factory_id, run.id, run.session_id, jsonb_build_object(
    'runId', run.id, 'sessionId', run.session_id, 'stageSlug', run.stage_slug,
    'stageId', coalesce(manifest.stage_id, run.stage_id), 'attempt', run.attempt_count,
    'modelProvider', run.model_provider, 'modelName', run.model_name,
    'runType', run.run_type, 'definitionRevisionId', manifest.definition_revision_id,
    'definitionDigest', manifest.definition_digest, 'inputSha', manifest.input_sha,
    'promptSha256', manifest.prompt_sha256
  ), p_actor_user_id
  from public.agent_runs run
  join public.sessions session on (session.workspace_id, session.id) = (run.workspace_id, run.session_id)
  -- A deleted stage clears run.stage_id while its attempt manifest remains retained.
  left join public.session_attempt_manifests manifest
    on (manifest.workspace_id, manifest.session_id, manifest.run_id, manifest.job_id, manifest.attempt_count)
      = (run.workspace_id, run.session_id, run.id, run.agent_job_id, run.attempt_count)
  where run.id = p_source_run_id and (session.workspace_id, session.factory_id) = (p_workspace_id, p_factory_id)
    and session.execution_purpose = 'production'
  returning id into task_id;
  if not found then
    raise exception 'Source run is unavailable in this factory.' using errcode = 'P0002';
  end if;

  insert into public.factory_benchmark_task_revisions(
    workspace_id, factory_id, task_id, revision_number, name, acceptance_criteria, tags,
    replay_eligibility, eligibility_reason, created_by
  ) values (
    p_workspace_id, p_factory_id, task_id, 1, btrim(p_name), p_acceptance_criteria,
    internal.normalize_factory_benchmark_tags(p_tags), p_replay_eligibility, p_eligibility_reason, p_actor_user_id
  ) returning * into result;
  return result;
end;
$function$;

-- Compares the stage a class names instead of its slug.
CREATE OR REPLACE FUNCTION internal.factory_routing_draft_retained_receipts(p_draft factory_definition_drafts)
 RETURNS TABLE(holder_draft_id uuid, rule_id uuid, retained boolean)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  previous_draft_id uuid;
  previous_draft public.factory_definition_drafts;
  previous_definition jsonb;
  definition jsonb := p_draft.definition_json::jsonb;
  holder uuid;
begin
  if jsonb_typeof(definition#>'{modelRouting,rules}') is distinct from 'array'
    or jsonb_typeof(definition#>'{modelRouting,taskClasses}') is distinct from 'array' then
    return;
  end if;
  select previous.id into previous_draft_id from public.factory_definition_drafts previous
  where (previous.workspace_id, previous.factory_id) = (p_draft.workspace_id, p_draft.factory_id)
    and previous.base_activation_number is not distinct from nullif(coalesce(p_draft.base_activation_number, 0), 0)
    and previous.id <> p_draft.id
  order by previous.created_at desc, previous.id desc limit 1;
  if previous_draft_id is null and p_draft.base_activation_number is not null then
    select revision.source_draft_id, revision.definition_json::jsonb into previous_draft_id, previous_definition
    from public.factory_definition_activations activation
    join public.factory_definition_revisions revision
      on (revision.workspace_id, revision.factory_id, revision.id) =
         (activation.workspace_id, activation.factory_id, activation.revision_id)
    where (activation.workspace_id, activation.factory_id, activation.activation_number) =
      (p_draft.workspace_id, p_draft.factory_id, p_draft.base_activation_number);
  end if;
  select * into previous_draft from public.factory_definition_drafts previous
  where (previous.workspace_id, previous.factory_id, previous.id) = (p_draft.workspace_id, p_draft.factory_id, previous_draft_id);
  if not found then return; end if;
  holder := internal.factory_routing_draft_receipt_holder(previous_draft.workspace_id, previous_draft.factory_id,
    previous_draft.id);
  if holder is null then return; end if;
  previous_definition := coalesce(previous_definition, previous_draft.definition_json::jsonb);

  return query
  select receipt.draft_id, receipt.rule_id,
    coalesce((previous_definition->'repositoryId', previous_definition->'pipelineId') is not distinct from
      (definition->'repositoryId', definition->'pipelineId')
      and matches.found#>'{previous,rule}' = matches.found#>'{next,rule}'
      and internal.routing_class_keeps_stage(previous_definition, matches.found#>>'{previous,classSlug}',
        definition, matches.found#>>'{next,classSlug}'), false)
  from public.factory_routing_draft_evidence receipt
  cross join lateral (
    -- Evidence qualifies the primary configuration and constraints. A display
    -- name or the response to an unavailable primary can change independently.
    select jsonb_object_agg(policy.side, exact.match) as found
    from (values ('previous', previous_definition), ('next', definition)) policy(side, body)
    cross join lateral (
      select (jsonb_agg(jsonb_build_object('rule', rule.value - 'onUnavailable', 'classSlug', task_class.value->>'slug')))->0 as match
      from jsonb_array_elements(case when jsonb_typeof(policy.body#>'{modelRouting,rules}') = 'array'
        then policy.body#>'{modelRouting,rules}' else '[]'::jsonb end) rule(value)
      join jsonb_array_elements(case when jsonb_typeof(policy.body#>'{modelRouting,taskClasses}') = 'array'
        then policy.body#>'{modelRouting,taskClasses}' else '[]'::jsonb end) task_class(value)
        on task_class.value->>'id' = rule.value->>'taskClassId'
      where rule.value->>'id' = receipt.rule_id::text
        and rule.value#>>'{configuration,experimentId}' = receipt.experiment_id::text
        and rule.value->'constraints' = receipt.evidence->'constraints'
        and task_class.value->>'slug' is not null
      having count(*) = 1
    ) exact
  ) matches
  where (receipt.workspace_id, receipt.factory_id, receipt.draft_id) =
    (previous_draft.workspace_id, previous_draft.factory_id, holder);
end;
$function$;

-- States the draft definition while its evidence is judged.
CREATE OR REPLACE FUNCTION public.save_factory_routing_draft(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_expected_activation_number bigint, p_definition_json text, p_canonical_digest text, p_settings_metadata jsonb, p_experiment_id uuid, p_candidate_key text, p_suite_revision_id uuid, p_scorer_revision_id uuid, p_rule_id uuid, p_request_id uuid, p_request_digest text, p_expected_draft_id uuid DEFAULT NULL::uuid)
 RETURNS factory_definition_drafts
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  prior public.factory_routing_draft_evidence;
  draft public.factory_definition_drafts;
  receipt jsonb;
begin
  perform internal.assert_checkpoint_publication_service();
  perform pg_advisory_xact_lock(hashtextextended(p_workspace_id::text, 0));
  perform internal.lock_factory_definition_head(
    p_workspace_id, p_factory_id, p_actor_user_id, p_expected_activation_number
  );
  select * into prior from public.factory_routing_draft_evidence stored
    where (stored.workspace_id, stored.factory_id, stored.request_id) = (p_workspace_id, p_factory_id, p_request_id)
      and stored.carried_from_draft_id is null;
  if found then
    if (prior.created_by, prior.request_digest) is distinct from (p_actor_user_id, p_request_digest) then
      raise exception 'This routing request ID was already used.' using errcode = 'PT409';
    end if;
    select * into strict draft from public.factory_definition_drafts stored
      where (stored.workspace_id, stored.factory_id, stored.id) = (prior.workspace_id, prior.factory_id, prior.draft_id);
    return draft;
  end if;

  -- The guarded save still performs its normal draft CAS, stage and component validation.
  -- A failed qualification rolls back the draft insert in this same transaction.
  -- The new draft carries the earlier receipts of other unchanged rules; this
  -- rule gets the receipt written below.
  perform set_config('wallie.routing_draft_rule_id', coalesce(p_rule_id::text, ''), true);
  draft := public.save_settings_factory_definition_draft(
    p_workspace_id, p_factory_id, p_actor_user_id, p_expected_activation_number,
    p_definition_json, p_canonical_digest, p_settings_metadata, p_expected_draft_id
  );
  perform set_config('wallie.routing_draft_rule_id', '', true);
  begin
    perform 1 from public.github_repositories repository
    join public.github_installations installation on (installation.workspace_id, installation.id) =
      (repository.workspace_id, repository.github_installation_id)
    where (repository.workspace_id, repository.factory_id, repository.id) =
      (p_workspace_id, p_factory_id, (draft.definition_json::jsonb->>'repositoryId')::uuid)
      and not repository.is_archived and not installation.suspended
    for share of repository, installation nowait;
    if not found then
      raise exception 'The factory writer repository or installation is unavailable.' using errcode = 'PT409';
    end if;
  exception when lock_not_available then
    raise exception 'The factory writer repository or installation is being updated.' using errcode = 'PT409';
  end;
  perform internal.set_routing_evidence_stages(draft.definition_json::jsonb);
  receipt := internal.qualify_factory_routing_draft(
    p_workspace_id, p_factory_id, p_actor_user_id, p_experiment_id, p_candidate_key,
    p_suite_revision_id, p_scorer_revision_id, draft.definition_json::jsonb, p_rule_id
  );
  perform internal.set_routing_evidence_stages(null);
  insert into public.factory_routing_draft_evidence(
    workspace_id, factory_id, draft_id, request_id, request_digest, created_by, experiment_id, candidate_key, evidence
  ) values (
    p_workspace_id, p_factory_id, draft.id, p_request_id, p_request_digest, p_actor_user_id,
    p_experiment_id, p_candidate_key, receipt
  );
  return draft;
end;
$function$;

-- States the draft definition while its evidence is judged.
CREATE OR REPLACE FUNCTION public.preview_factory_model_routing(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_expected_activation_number bigint, p_draft_id uuid, p_task_class_slug text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor_id uuid;
  draft public.factory_definition_drafts;
  definition jsonb;
  preview public.session_factory_admission_inputs;
  execution_grant public.factory_execution_grants;
  resolved jsonb;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_draft_id is null or (p_task_class_slug is not null and
    (length(p_task_class_slug) > 64 or p_task_class_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$')) then
    raise exception 'Select a saved definition and valid routing task class.' using errcode = '22023';
  end if;
  perform internal.lock_factory_definition_head(
    p_workspace_id, p_factory_id, p_actor_user_id, p_expected_activation_number);
  if internal.latest_factory_draft_id(p_workspace_id, p_factory_id, p_expected_activation_number) is distinct from p_draft_id then
    raise exception 'The factory draft changed. Reload before previewing.' using errcode = 'PT409';
  end if;
  begin
    select member.id into actor_id from public.workspace_members member
    where (member.workspace_id, member.user_id) = (p_workspace_id, p_actor_user_id)
      and member.kind = 'human' and member.is_active and member.role in ('owner', 'admin') for share nowait;
    if not found then raise exception 'Active workspace manager required.' using errcode = '42501'; end if;
  exception when lock_not_available then
    raise exception 'Factory manager access is changing. Retry shortly.' using errcode = 'PT409';
  end;
  select * into strict draft from public.factory_definition_drafts saved
  where (saved.workspace_id, saved.factory_id, saved.id) = (p_workspace_id, p_factory_id, p_draft_id);
  definition := draft.definition_json::jsonb;
  if definition ? 'modelRouting' then
    preview.workspace_id := draft.workspace_id;
    preview.factory_id := draft.factory_id;
    preview.github_repository_id := (definition->>'repositoryId')::uuid;
    preview.execution_policy_revision_id := (definition->>'executionPolicyRevisionId')::uuid;
    if definition ? 'executionGrant' then
      -- Keep the declared grant on the preview even when it cannot resolve. The
      -- same target check will report unavailable authority without using personal credentials.
      preview.execution_grant_id := (definition#>>'{executionGrant,id}')::uuid;
      preview.execution_grant_version := (definition#>>'{executionGrant,version}')::bigint;
      begin
        execution_grant := internal.resolve_definition_execution_grant(draft.workspace_id, draft.factory_id,
          definition, preview.github_repository_id, preview.execution_policy_revision_id);
        perform internal.assert_factory_grant_invoker(draft.workspace_id, draft.factory_id, actor_id);
        perform internal.lock_definition_credential_binding(draft.workspace_id, draft.factory_id, definition,
          execution_grant.id, execution_grant.service_principal_id);
        preview.credential_owner_service_principal_id := execution_grant.service_principal_id;
      exception when sqlstate '42501' or sqlstate 'PT409' or sqlstate 'PT422' then
        preview.credential_owner_service_principal_id := null;
      end;
    else
      preview.credential_owner_member_id := actor_id;
    end if;
    perform internal.set_routing_evidence_stages(definition);
    resolved := internal.resolve_factory_model_routing_policy(
      definition->'modelRouting', preview, null::public.sessions, p_task_class_slug);
    perform internal.set_routing_evidence_stages(null);
  end if;
  return jsonb_build_object('draftId', draft.id, 'draftDigest', draft.canonical_digest, 'decision', resolved);
end;
$function$;

-- States the reviewed definition while its evidence is judged.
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
  perform internal.set_routing_evidence_stages(definition);
  -- Requalify every receipt the draft retains, one per rule.
  for evidence in select receipt.* from public.factory_routing_draft_evidence receipt
    where (receipt.workspace_id, receipt.factory_id, receipt.draft_id) = (p_workspace_id, p_factory_id, evidence.draft_id)
    order by receipt.rule_id
  loop
  perform internal.qualify_factory_routing_draft(p_workspace_id, p_factory_id, p_actor_user_id,
    evidence.experiment_id, evidence.candidate_key, (evidence.evidence#>>'{suite,revisionId}')::uuid,
    (evidence.evidence->>'scorerRevisionId')::uuid, definition, (evidence.evidence->>'ruleId')::uuid);
  end loop;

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
  perform internal.set_routing_evidence_stages(null);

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

-- States the restored definition while its evidence is judged.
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
    perform internal.set_routing_evidence_stages(workflow);
    -- An adoption source already binds this reviewed revision and digest.
    -- Both provenance paths still revalidate every retained target below.
    if prior_review.source_improvement_adoption_id is null then
      select * into evidence from public.factory_routing_draft_evidence receipt
      where (receipt.workspace_id,receipt.factory_id,receipt.draft_id) =
        (p_workspace_id,p_factory_id,prior_review.benchmark_evidence_draft_id);
      if not found then raise exception 'The prior reviewed activation lacks its exact benchmark evidence.' using errcode = 'PT422'; end if;
      -- Requalify every receipt the reviewed activation retained, one per rule.
      for evidence in select receipt.* from public.factory_routing_draft_evidence receipt
        where (receipt.workspace_id,receipt.factory_id,receipt.draft_id) =
          (p_workspace_id,p_factory_id,prior_review.benchmark_evidence_draft_id)
        order by receipt.rule_id
      loop
      perform internal.qualify_factory_routing_draft(p_workspace_id,p_factory_id,p_actor_user_id,
        evidence.experiment_id,evidence.candidate_key,(evidence.evidence#>>'{suite,revisionId}')::uuid,
        (evidence.evidence->>'scorerRevisionId')::uuid,workflow,(evidence.evidence->>'ruleId')::uuid);
      end loop;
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
    perform internal.set_routing_evidence_stages(null);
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

-- States the candidate definition while its evidence is judged.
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

  perform internal.set_routing_evidence_stages(p_candidate);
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
  perform internal.set_routing_evidence_stages(null);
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

-- States the candidate definition while its evidence is judged.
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
  perform internal.set_routing_evidence_stages(p_candidate);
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
  perform internal.set_routing_evidence_stages(null);
end;
$function$;

-- States the pinned definition while its evidence is judged.
CREATE OR REPLACE FUNCTION internal.resolve_factory_model_routing(admission session_factory_admission_inputs, session_row sessions, task_class_slug text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  definition jsonb;
  resolved jsonb;
begin
  select revision.definition_json::jsonb into definition
  from public.factory_definition_revisions revision
  where (revision.workspace_id, revision.factory_id, revision.id, revision.canonical_digest) =
    (admission.workspace_id, admission.factory_id, admission.definition_revision_id, admission.definition_digest);
  perform internal.set_routing_evidence_stages(definition);
  resolved := internal.resolve_factory_model_routing_policy(definition->'modelRouting', admission, session_row, task_class_slug);
  perform internal.set_routing_evidence_stages(null);
  return resolved || jsonb_build_object('mode', 'shadow', 'policyRevisionId', admission.definition_revision_id,
    'policyDigest', admission.definition_digest);
end;
$function$;

-- States the baseline definition while its evidence is judged.
CREATE OR REPLACE FUNCTION internal.make_factory_routing_canary_baseline(canary factory_routing_canaries, admission session_factory_admission_inputs, owner sessions, workflow jsonb, task_class_slug text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  reviewed public.factory_routing_activations;
  definition jsonb;
  decision jsonb;
  personal_user_id uuid;
begin
  select * into reviewed from public.factory_routing_activations activation
  where (activation.workspace_id, activation.factory_id, activation.activation_number, activation.revision_id) =
    (canary.workspace_id, canary.factory_id, canary.baseline_activation_number, canary.baseline_revision_id);
  if found then
    select revision.definition_json::jsonb into strict definition from public.factory_definition_revisions revision
    where (revision.workspace_id, revision.factory_id, revision.id, revision.canonical_digest) =
      (reviewed.workspace_id, reviewed.factory_id, reviewed.revision_id, reviewed.draft_digest);
    perform internal.set_routing_evidence_stages(definition);
    decision := internal.resolve_factory_model_routing_policy(definition->'modelRouting', admission, owner, task_class_slug);
    perform internal.set_routing_evidence_stages(null);
    if decision->>'disposition' is distinct from 'selected'
      or not reviewed.reviewed_targets @> jsonb_build_array(jsonb_build_object(
        'ruleId', decision->'ruleId', 'target', decision->'source', 'configuration', decision->'configuration')) then
      raise exception 'The reviewed routing baseline escalated this task (%)', coalesce(decision->>'reason', 'invalid_policy')
        using errcode = 'PT422';
    end if;
    return internal.make_factory_routing_execution(admission, workflow, decision->'configuration', decision->>'benchmarkCandidateKey');
  end if;

  -- Reviewed heads otherwise rely on target authorization. The shadow control
  -- retains the exact base profile and must check its actual personal authority.
  if admission.execution_grant_id is null then
    select member.user_id into personal_user_id from public.workspace_members member
    where (member.workspace_id, member.id) = (admission.workspace_id, admission.credential_owner_member_id)
      and member.kind = 'human' and member.is_active for share;
    if personal_user_id is null then raise exception 'The baseline credential owner is unavailable.' using errcode = '42501'; end if;
    perform internal.assert_current_factory_agent_credential(personal_user_id, workflow#>>'{agent,provider}', workflow#>>'{agent,model}');
  end if;
  return null;
end;
$function$;

-- States the baseline definition while its evidence is judged.
CREATE OR REPLACE FUNCTION internal.make_factory_routing_canary_ineligible_baseline(canary factory_routing_canaries, admission session_factory_admission_inputs, owner sessions, workflow jsonb, task_class_slug text, OUT routed boolean, OUT execution jsonb)
 RETURNS record
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  reviewed public.factory_routing_activations;
  definition jsonb;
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
  select revision.definition_json::jsonb into strict definition
  from public.factory_definition_revisions revision
  where (revision.workspace_id, revision.factory_id, revision.id, revision.canonical_digest) =
    (reviewed.workspace_id, reviewed.factory_id, reviewed.revision_id, reviewed.draft_digest);
  perform internal.set_routing_evidence_stages(definition);
  decision := internal.resolve_factory_model_routing_policy(definition->'modelRouting', admission, owner, task_class_slug);
  perform internal.set_routing_evidence_stages(null);
  routed := decision->>'disposition' is not distinct from 'selected'
    and reviewed.reviewed_targets @> jsonb_build_array(jsonb_build_object(
      'ruleId', decision->'ruleId', 'target', decision->'source', 'configuration', decision->'configuration'));
  if routed then
    execution := internal.make_factory_routing_execution(admission, workflow,
      decision->'configuration', decision->>'benchmarkCandidateKey');
  end if;
end;
$function$;

-- States the pinned definition while its evidence is judged.
CREATE OR REPLACE FUNCTION public.create_session_command_with_routing_override(target_workspace_id uuid, creator_member_id uuid, target_request_id uuid, target_request_hash text, expected_factory_definition_digest text, session_title text, session_prompt_md text, agent_model_provider text, agent_model_name text, session_attachment_ids uuid[], p_routing_override jsonb, session_linear_issue_id text DEFAULT NULL::text, session_linear_issue_url text DEFAULT NULL::text, session_github_repository_id uuid DEFAULT NULL::uuid, selected_pipeline_id uuid DEFAULT NULL::uuid, selected_stage_ids uuid[] DEFAULT NULL::uuid[], source_session_id uuid DEFAULT NULL::uuid, target_factory_id uuid DEFAULT NULL::uuid, draft_specification boolean DEFAULT false, auto_approve_plan_stage boolean DEFAULT false)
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
  if auto_approve_plan_stage is null then
    raise exception 'Invalid plan auto-approval option.' using errcode = '22023';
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
    target_request_id, target_request_hash, actual_factory_id, source_session_id, draft_specification,
    null, auto_approve_plan_stage);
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
    selected_stage_ids, source_session_id, actual_factory_id, draft_specification,
    null, auto_approve_plan_stage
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
  perform internal.set_routing_evidence_stages(workflow);
  select * into checked from internal.check_factory_model_routing_target(admission, owner, configuration, rule->'constraints',
    stage_decision.stage_slug);
  perform internal.set_routing_evidence_stages(null);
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
