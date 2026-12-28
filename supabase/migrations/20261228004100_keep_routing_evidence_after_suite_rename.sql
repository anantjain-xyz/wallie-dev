-- Migration: keep_routing_evidence_after_suite_rename
--
-- Every save of a benchmark suite appends a revision, and the name is stored on
-- the revision. The routing checks took any later revision as proof that the
-- comparison behind a rule was out of date, so renaming a suite made reviewed
-- routing unavailable and new sessions were refused until the same tasks were
-- compared again.
--
-- A comparison now goes out of date only when the suite's latest revision holds
-- other task revisions or has another purpose. Purpose still counts: receipts
-- record whether the evidence came from a regression or a holdout suite. The
-- check reads the stored revisions, so it also repairs suites renamed before
-- this migration, and no row changes.

set lock_timeout = '5s';

-- True when the suite's latest revision differs from the pinned one in its
-- purpose or its exact task revisions.
create function internal.factory_benchmark_suite_changed(pinned public.factory_benchmark_suite_revisions)
returns boolean
language sql
stable
set search_path = ''
as $$
  select latest.id <> pinned.id and (
    latest.purpose <> pinned.purpose
    or exists (
      select 1 from (
        select member.task_id, member.task_revision_id from public.factory_benchmark_suite_members member
        where (member.workspace_id, member.factory_id, member.suite_revision_id) =
          (pinned.workspace_id, pinned.factory_id, pinned.id)
      ) before
      full join (
        select member.task_id, member.task_revision_id from public.factory_benchmark_suite_members member
        where (member.workspace_id, member.factory_id, member.suite_revision_id) =
          (latest.workspace_id, latest.factory_id, latest.id)
      ) after using (task_id)
      where before.task_revision_id is distinct from after.task_revision_id
    )
  )
  from public.factory_benchmark_suite_revisions latest
  where (latest.workspace_id, latest.factory_id, latest.suite_id) =
    (pinned.workspace_id, pinned.factory_id, pinned.suite_id)
  order by latest.revision_number desc limit 1;
$$;

revoke all on function internal.factory_benchmark_suite_changed(public.factory_benchmark_suite_revisions) from public;

CREATE OR REPLACE FUNCTION internal.factory_routing_qualification_reasons(p_workspace_id uuid, p_factory_id uuid, p_configuration jsonb) RETURNS text[]
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
declare
  experiment public.factory_benchmark_experiments;
  candidate public.factory_benchmark_experiment_candidates;
  candidate_definition jsonb;
  suite public.factory_benchmark_suite_revisions;
  scorer_ids uuid[];
  profile record;
  reasons text[] := '{}';
begin
  if not (coalesce(pg_input_is_valid(p_configuration->>'experimentId','uuid'),false)
    and coalesce(pg_input_is_valid(p_configuration->>'definitionRevisionId','uuid'),false)
    and coalesce(pg_input_is_valid(p_configuration->>'qualificationId','uuid'),false)) then
    return array['candidate_unavailable'];
  end if;
  select * into experiment from public.factory_benchmark_experiments frozen
  where (frozen.workspace_id,frozen.factory_id,frozen.id) =
    (p_workspace_id,p_factory_id,(p_configuration->>'experimentId')::uuid);
  if not found then return array['candidate_unavailable']; end if;
  select * into candidate from public.factory_benchmark_experiment_candidates stored
  where (stored.workspace_id,stored.factory_id,stored.experiment_id,stored.definition_revision_id) =
    (p_workspace_id,p_factory_id,experiment.id,(p_configuration->>'definitionRevisionId')::uuid)
  order by (stored.qualification_id = (p_configuration->>'qualificationId')::uuid
    and stored.canonical_model_key = p_configuration->>'modelKey'
    and stored.harness = p_configuration->>'harness'
    and stored.worker_runtime = p_configuration->>'workerRuntime') desc nulls last,
    (stored.qualification_id = (p_configuration->>'qualificationId')::uuid) desc,
    ((case when stored.canonical_model_key = p_configuration->>'modelKey' then 1 else 0 end)
      + (case when stored.harness = p_configuration->>'harness' then 1 else 0 end)
      + (case when stored.worker_runtime = p_configuration->>'workerRuntime' then 1 else 0 end)) desc,
    stored.candidate_key
  limit 1;
  if not found then return array['definition_changed']; end if;
  select revision.definition_json::jsonb into candidate_definition from public.factory_definition_revisions revision
  where (revision.workspace_id,revision.factory_id,revision.id,revision.canonical_digest) =
    (p_workspace_id,p_factory_id,candidate.definition_revision_id,candidate.definition_digest);
  if candidate_definition is null
    or candidate_definition#>>'{implementationAgent,agentId}' is distinct from p_configuration->>'agentId' then
    reasons := array_append(reasons,'definition_changed');
  end if;
  if candidate.canonical_model_key is distinct from p_configuration->>'modelKey' then
    reasons := array_append(reasons,'model_changed');
  end if;
  if candidate.harness is distinct from p_configuration->>'harness' then
    reasons := array_append(reasons,'harness_changed');
  end if;
  if candidate.worker_runtime is distinct from p_configuration->>'workerRuntime' then
    reasons := array_append(reasons,'runtime_changed');
  end if;
  if candidate.qualification_id::text is distinct from p_configuration->>'qualificationId' then
    reasons := array_append(reasons,'qualification_changed');
  end if;
  select * into suite from public.factory_benchmark_suite_revisions pinned
  where (pinned.workspace_id,pinned.factory_id,pinned.id) = (p_workspace_id,p_factory_id,experiment.suite_revision_id);
  if not found or internal.factory_benchmark_suite_changed(suite) then
    reasons := array_append(reasons,'suite_revision_changed');
  end if;
  select array_agg(dimension.scorer_revision_id) into scorer_ids
  from public.factory_benchmark_evaluation_dimensions dimension
  where (dimension.workspace_id,dimension.factory_id,dimension.experiment_id) = (p_workspace_id,p_factory_id,experiment.id)
    and (p_configuration->>'scorerRevisionId' is null or dimension.scorer_revision_id::text = p_configuration->>'scorerRevisionId');
  if cardinality(scorer_ids) is distinct from 1 then
    reasons := array_append(reasons,'scorer_unavailable');
  elsif exists (
    select 1 from public.factory_scorer_revisions pinned
    join public.factory_scorer_revisions newer using(workspace_id,factory_id,scorer_id)
    where (pinned.workspace_id,pinned.factory_id,pinned.id) = (p_workspace_id,p_factory_id,scorer_ids[1])
      and newer.revision_number > pinned.revision_number
  ) then
    reasons := array_append(reasons,'scorer_revision_changed');
  end if;
  if exists (
    select 1 from internal.factory_benchmark_replay_revocations revoked
    where revoked.policy_revision_id = experiment.policy_revision_id
    union all
    select 1 from internal.factory_benchmark_replay_policy_fixtures fixture
    join internal.factory_benchmark_replay_revocations revoked using(fixture_revision_id)
    where fixture.policy_revision_id = experiment.policy_revision_id
  ) then
    reasons := array_append(reasons,'replay_policy_revoked');
  end if;

  if internal.factory_connected_sandbox_revision(p_workspace_id,candidate.sandbox_provider) is distinct from
    candidate.sandbox_connection_revision then
    reasons := array_append(reasons,'sandbox_connection_changed');
  else
    select available.* into profile
    from internal.factory_benchmark_axis_profiles(p_workspace_id,p_factory_id,suite.id,array[candidate.definition_revision_id]) available
    where (available.definition_id,available.definition_digest,available.model_key,available.harness,
      available.harness_model,available.worker_runtime,available.sandbox_provider) =
      (candidate.definition_revision_id,candidate.definition_digest,candidate.canonical_model_key,candidate.harness,
        candidate.model,candidate.worker_runtime,candidate.sandbox_provider)
    order by (available.id = candidate.qualification_id and available.toolchain_digest = candidate.toolchain_digest
      and available.sandbox_connection_revision = candidate.sandbox_connection_revision and available.unavailable_reason is null) desc,
      available.id
    limit 1;
    if not found or profile.unavailable_reason is not null or exists (
      select 1 from public.workspace_sandbox_connection_mutations mutation
      where (mutation.workspace_id,mutation.provider) = (p_workspace_id,candidate.sandbox_provider)
        and mutation.expires_at > statement_timestamp()
    ) then
      reasons := array_append(reasons,'capability_unavailable');
    elsif profile.sandbox_connection_revision is distinct from candidate.sandbox_connection_revision then
      reasons := array_append(reasons,'sandbox_connection_changed');
    elsif profile.toolchain_digest is distinct from candidate.toolchain_digest then
      reasons := array_append(reasons,'toolchain_changed');
    elsif profile.id is distinct from candidate.qualification_id and not ('qualification_changed' = any(reasons)) then
      reasons := array_append(reasons,'qualification_changed');
    end if;
  end if;
  return reasons;
end;
$$;

CREATE OR REPLACE FUNCTION internal.qualify_factory_routing_draft(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_experiment_id uuid, p_candidate_key text, p_suite_revision_id uuid, p_scorer_revision_id uuid, p_definition jsonb, p_rule_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    SET "TimeZone" TO 'UTC'
    AS $$
declare
  experiment public.factory_benchmark_experiments;
  suite public.factory_benchmark_suite_revisions;
  candidate public.factory_benchmark_experiment_candidates;
  scorer public.factory_scorer_revisions;
  candidate_definition jsonb;
  rule jsonb;
  task_class_name text;
  task_class_slug text;
  stage_matched boolean;
  stage_slug text;
  limits jsonb;
  frontier jsonb;
  observed jsonb;
  resolved integer;
  observed_cost numeric;
  latency_ms bigint;
  priced boolean;
begin
  select * into experiment from public.factory_benchmark_experiments row
    where (row.workspace_id, row.factory_id, row.id) = (p_workspace_id, p_factory_id, p_experiment_id);
  select * into candidate from public.factory_benchmark_experiment_candidates row
    where (row.workspace_id, row.factory_id, row.experiment_id, row.candidate_key) =
      (p_workspace_id, p_factory_id, p_experiment_id, p_candidate_key);
  if candidate.candidate_key is null or candidate.qualification_id is null then
    raise exception 'This candidate has no exact benchmark qualification.' using errcode = 'PT422';
  end if;
  if exists (
    select 1 from public.workspace_sandbox_connection_mutations mutation
    where (mutation.workspace_id, mutation.provider) = (p_workspace_id, candidate.sandbox_provider)
      and mutation.expires_at > clock_timestamp()
  ) then
    raise exception 'The sandbox connection is being updated. Retry after the change finishes.' using errcode = 'PT409';
  end if;

  select * into suite from public.factory_benchmark_suite_revisions revision
    where (revision.workspace_id, revision.factory_id, revision.id) =
      (p_workspace_id, p_factory_id, experiment.suite_revision_id);
  select revision.* into scorer from public.factory_benchmark_evaluation_dimensions dimension
    join public.factory_scorer_revisions revision on (revision.workspace_id, revision.factory_id, revision.id) =
      (dimension.workspace_id, dimension.factory_id, dimension.scorer_revision_id)
    where (dimension.workspace_id, dimension.factory_id, dimension.experiment_id, dimension.scorer_revision_id) =
      (p_workspace_id, p_factory_id, p_experiment_id, p_scorer_revision_id);
  if suite.id is distinct from p_suite_revision_id or internal.factory_benchmark_suite_changed(suite) then
    raise exception 'The suite revision changed. Run a new comparison before applying it.' using errcode = 'PT409';
  end if;
  if scorer.id is null or exists (
    select 1 from public.factory_scorer_revisions newer
    where (newer.workspace_id, newer.factory_id, newer.scorer_id) = (p_workspace_id, p_factory_id, scorer.scorer_id)
      and newer.revision_number > scorer.revision_number
  ) then
    raise exception 'The selected scorer is unavailable or has a newer revision. Run a new comparison.' using errcode = 'PT409';
  end if;
  if exists (
    select 1 from internal.factory_benchmark_replay_revocations revocation
    where revocation.policy_revision_id = experiment.policy_revision_id
    union all
    select 1 from internal.factory_benchmark_replay_policy_fixtures fixture
    join internal.factory_benchmark_replay_revocations revocation using (fixture_revision_id)
    where fixture.policy_revision_id = experiment.policy_revision_id
  ) or not exists (
    select 1 from internal.factory_benchmark_axis_profiles(
      p_workspace_id, p_factory_id, suite.id, array[candidate.definition_revision_id]
    ) profile
    where (profile.id, profile.definition_id, profile.definition_digest, profile.model_key,
      profile.harness, profile.worker_runtime, profile.sandbox_connection_revision, profile.toolchain_digest) =
      (candidate.qualification_id, candidate.definition_revision_id, candidate.definition_digest,
      candidate.canonical_model_key, candidate.harness, candidate.worker_runtime,
      candidate.sandbox_connection_revision, candidate.toolchain_digest)
      and profile.unavailable_reason is null
  ) then
    raise exception 'The replay policy or execution qualification changed. Run a new comparison.' using errcode = 'PT409';
  end if;

  select definition.definition_json::jsonb into candidate_definition
    from public.factory_definition_revisions definition
    where (definition.workspace_id, definition.factory_id, definition.id, definition.canonical_digest) =
      (p_workspace_id, p_factory_id, candidate.definition_revision_id, candidate.definition_digest);
  select entry.value into rule from jsonb_array_elements(p_definition#>'{modelRouting,rules}') entry
    where entry.value->>'id' = p_rule_id::text;
  select entry.value->>'name', entry.value->>'slug' into task_class_name, task_class_slug
    from jsonb_array_elements(p_definition#>'{modelRouting,taskClasses}') entry
    where entry.value->>'id' = rule->>'taskClassId';
  -- A version 2 policy decides routing per stage, so its evidence comes only
  -- from tasks captured from the stage whose slug equals the task class slug.
  -- Version 1 keeps the whole comparison.
  stage_matched := coalesce(p_definition#>'{modelRouting,version}' = '2'::jsonb, false);
  stage_slug := case when stage_matched then task_class_slug end;
  if candidate_definition is null or
    task_class_name is null or (stage_matched and task_class_slug is null) or
    (candidate_definition->>'repositoryId', candidate_definition->>'pipelineId') is distinct from
    (p_definition->>'repositoryId', p_definition->>'pipelineId') or
    rule->'configuration' is distinct from jsonb_build_object(
      'agentId', candidate_definition#>>'{implementationAgent,agentId}',
      'definitionRevisionId', candidate.definition_revision_id, 'experimentId', p_experiment_id,
      'qualificationId', candidate.qualification_id, 'scorerRevisionId', scorer.id, 'modelKey', candidate.canonical_model_key,
      'harness', candidate.harness, 'workerRuntime', candidate.worker_runtime
    ) then
    raise exception 'The benchmark configuration does not match this routing draft.' using errcode = 'PT422';
  end if;

  limits := rule->'constraints';
  if limits->>'minConfidenceBps' is not null then
    raise exception 'The comparison does not have a measured confidence value for this limit.' using errcode = 'PT422';
  end if;
  frontier := internal.factory_benchmark_frontier(p_workspace_id, p_factory_id,
    p_experiment_id, p_actor_user_id, scorer.id, null, 100,
    (limits->>'qualityFloorBps')::integer, (limits->>'minResolvedTrials')::integer, stage_slug);
  select item.value into observed from jsonb_array_elements(frontier->'items') item
    where item.value->>'candidateKey' = candidate.candidate_key;
  if frontier#>>'{recommendation,reason}' = 'comparison_in_progress' then
    raise exception 'The comparison is still in progress.' using errcode = 'PT422';
  end if;
  if observed#>'{exclusions}' ? 'below_quality_floor' then
    raise exception 'The measured pass rate is below the selected quality floor.' using errcode = 'PT422';
  end if;
  if observed#>'{exclusions}' ? 'insufficient_samples' then
    raise exception 'The candidate has fewer resolved trials than the selected minimum.' using errcode = 'PT422';
  end if;
  observed_cost := (observed#>>'{cost,meanCostUsd}')::numeric;
  if observed#>'{exclusions}' ?| array['unavailable_cost', 'estimated_cost'] then
    raise exception 'The candidate needs measured or priced cost for all comparable trials.' using errcode = 'PT422';
  end if;
  if observed#>>'{status}' is null or observed#>>'{status}' = 'excluded' or observed_cost is null then
    raise exception 'The candidate does not have complete comparable quality and cost evidence.' using errcode = 'PT422';
  end if;
  resolved := (observed#>>'{counts,resolved}')::integer;
  priced := observed#>>'{cost,provenance}' = 'priced';
  if coalesce((observed#>>'{cost,measuredUsd}')::numeric, 0) + coalesce((observed#>>'{cost,pricedUsd}')::numeric, 0)
    > resolved * (limits->>'maxMeanCostUsd')::numeric then
    raise exception '% mean cost exceeds the selected ceiling.', case when priced then 'The priced' else 'The measured' end
      using errcode = 'PT422';
  end if;
  select ceil(percentile_cont(0.95) within group (order by trial.wall_runtime_ms))::bigint into latency_ms
    from internal.factory_benchmark_comparison_trial_facts(
      p_workspace_id, p_factory_id, p_experiment_id, statement_timestamp()
    ) trial
    where trial.candidate_key = candidate.candidate_key and trial.eligibility = 'eligible'
      and (stage_slug is null or internal.factory_benchmark_task_revision_stage_slug(
        p_workspace_id, p_factory_id, trial.task_revision_id) = stage_slug)
    having count(*) = resolved and count(trial.wall_runtime_ms) = resolved;
  if limits->>'maxLatencyMs' is not null and latency_ms is null then
    raise exception 'Wall latency is unavailable for one or more comparable trials.' using errcode = 'PT422';
  end if;
  if latency_ms > (limits->>'maxLatencyMs')::integer then
    raise exception 'The measured p95 wall latency exceeds the selected ceiling.' using errcode = 'PT422';
  end if;

  -- Measured evidence keeps the original receipt. Priced evidence names its
  -- provenance and the exact pinned price revision instead of a measured mean.
  return jsonb_build_object(
    'version', case when priced then 2 else 1 end, 'experimentId', experiment.id, 'candidateKey', candidate.candidate_key,
    'suite', jsonb_build_object('id', suite.suite_id, 'revisionId', suite.id, 'purpose', suite.purpose, 'name', suite.name),
    'scorerRevisionId', scorer.id, 'scorerName', frontier#>>'{scorer,name}',
    'taskClassName', task_class_name, 'constraints', limits,
    'definitionDigest', candidate.definition_digest, 'replayPolicyRevisionId', experiment.policy_revision_id,
    'replayPolicyDigest', experiment.policy_digest, 'ruleId', p_rule_id, 'capturedAt', statement_timestamp(),
    'qualityPassRateBps', observed#>'{quality,passRateBps}', 'resolvedTrials', resolved,
    'p95WallLatencyMs', latency_ms, 'isRecommended', observed->'isRecommended'
  ) || case when priced then jsonb_build_object('meanCostUsd', observed#>>'{cost,meanCostUsd}',
      'costProvenance', 'priced', 'priceRevisionIds', jsonb_build_array(candidate.price_revision_id))
    else jsonb_build_object('measuredMeanCostUsd', observed#>>'{cost,meanCostUsd}') end
    -- Only stage-matched receipts name the stage their evidence came from.
    || case when stage_matched then jsonb_build_object('evidenceStageSlug', stage_slug)
      else '{}'::jsonb end;
end;
$$;
