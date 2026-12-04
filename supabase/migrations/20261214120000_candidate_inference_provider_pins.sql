-- Select the inference provider of the candidate at every benchmark pin site,
-- without changing behaviour.
--
-- Each site that pins or checks a live inference connection used to name the
-- qualified live runner (internal.qualified_benchmark_runner_revision()). A
-- second provider needs each candidate to run on its own provider, so every
-- site now derives the provider from the frozen candidate's canonical model
-- key (`<provider_id>/<upstream model id>`), and the runner revision from that
-- provider's registry row. A trial and a schedule pin the runner of their
-- candidates' provider. A connection of another provider than the candidate's
-- is refused exactly like a missing one; nothing falls back to another
-- provider's key.
--
-- Only `openai` is registered, every frozen candidate's model key starts with
-- `openai/`, so every lookup returns what the qualified runner returned and
-- every result, error code and message is unchanged. The parity test
-- src/lib/factory-benchmarks/candidate-provider-pins.sql-parity.test.ts
-- requires each replaced body to equal its previous definition with exactly
-- the listed substitutions applied.

create function internal.benchmark_inference_runner_for_provider(p_provider_id text)
returns text language sql stable set search_path = '' as $$
  select provider.runner_revision from internal.benchmark_inference_providers provider
  where provider.provider_id = p_provider_id
$$;

-- The runner revision of a canonical model key's provider, or null.
create function internal.benchmark_inference_runner_for_model_key(p_model_key text)
returns text language sql stable set search_path = '' as $$
  select internal.benchmark_inference_runner_for_provider(internal.benchmark_inference_provider_for_model_key(p_model_key))
$$;

revoke all on function internal.benchmark_inference_runner_for_provider(text) from public, anon, authenticated, service_role;
revoke all on function internal.benchmark_inference_runner_for_model_key(text) from public, anon, authenticated, service_role;

-- The live schedule takes the runner revision the caller expects, so a
-- request for one provider's runner cannot pin another provider's
-- connection. PostgREST cannot choose between overloads that differ only by a
-- defaulted argument, so the new signature replaces the old one; a null
-- runner (an older caller) pins the runner of the connection's provider.
drop function public.configure_factory_benchmark_live_schedule(uuid,uuid,uuid,uuid,uuid,numeric,numeric,numeric,integer,integer);

CREATE OR REPLACE FUNCTION internal.factory_benchmark_axis_profiles(p_workspace_id uuid, p_factory_id uuid, p_suite_revision_id uuid, p_definition_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(id uuid, definition_id uuid, definition_digest text, model_key text, harness text, harness_model text, worker_runtime text, sandbox_provider text, sandbox_connection_revision uuid, toolchain text, toolchain_digest text, unavailable_reason text)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with node_profiles as (
    select * from internal.factory_benchmark_node_axis_profiles(p_workspace_id,p_factory_id,p_suite_revision_id,p_definition_ids)
  )
  select node.* from node_profiles node
  union all
  select node.id,node.definition_id,node.definition_digest,node.model_key,node.harness,node.harness_model,'workerd'::text,
    node.sandbox_provider,node.sandbox_connection_revision,node.toolchain,
    encode(sha256(convert_to(jsonb_build_array(internal.benchmark_inference_runner_for_model_key(node.model_key),node.toolchain_digest,
      connection.id,connection.profile->>'image',connection.profile->node.harness)::text,'UTF8')),'hex'),
    coalesce(node.unavailable_reason,case when split_part(node.toolchain,' ',2) is distinct from
      connection.profile->node.harness->>'cliVersion'
      then 'The checked CLI version differs from the managed replay image.' end)
  from node_profiles node
  join internal.factory_benchmark_inference_connections connection
    on (connection.workspace_id,connection.factory_id,connection.sandbox_connection_revision) =
      (p_workspace_id,p_factory_id,node.sandbox_connection_revision)
    and connection.revoked_at is null
    and connection.provider_id = internal.benchmark_inference_provider_for_model_key(node.model_key)
$function$;

CREATE OR REPLACE FUNCTION internal.freeze_factory_benchmark_experiment_axes(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_experiment_id uuid, p_suite_revision_id uuid, p_policy_revision_id uuid, p_candidates jsonb, p_repetitions integer, p_seed integer, p_timeout_ms integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  experiment public.factory_benchmark_experiments;
  requested jsonb;
  resolved jsonb;
  unavailable_reason text;
  definition_ids uuid[];
  canonical_request text;
  selected_policy public.factory_benchmark_replay_policy_revisions;
  num_candidates integer;
  num_tasks integer;
  num_eligible integer;
  num_trials bigint;
  num_inserted integer;
begin
  perform internal.assert_checkpoint_publication_service();
  perform internal.assert_factory_manager(p_workspace_id, p_factory_id, p_actor_user_id);
  perform internal.validate_benchmark_experiment_parameters(p_experiment_id, p_suite_revision_id,
    p_policy_revision_id, p_repetitions, p_seed, p_timeout_ms);
  if jsonb_typeof(p_candidates) is distinct from 'array' then
    raise exception 'Provide comparison candidate axes.' using errcode = '22023';
  end if;
  num_candidates := jsonb_array_length(p_candidates);
  if num_candidates not between 2 and 100 or exists (
    select 1 from jsonb_array_elements(p_candidates) choice(value)
    where case when jsonb_typeof(choice.value) is distinct from 'object' then true else
      choice.value - array['definitionRevisionId','qualificationId','workerRuntime'] <> '{}'::jsonb
      or not coalesce(pg_input_is_valid(choice.value->>'definitionRevisionId', 'uuid'), false)
      or not coalesce(pg_input_is_valid(choice.value->>'qualificationId', 'uuid'), false)
      or not coalesce(choice.value->>'workerRuntime' in ('node','workerd'), false) end
  ) then
    raise exception 'Provide exact definition and qualification IDs and a known worker runtime.' using errcode = '22023';
  end if;
  with choices as (
    select (value->>'definitionRevisionId')::uuid as definition_id,
      (value->>'qualificationId')::uuid as qualification_id, value->>'workerRuntime' as worker,
      position
    from jsonb_array_elements(p_candidates) with ordinality as choice(value, position)
  )
  select jsonb_agg(jsonb_build_array(definition_id, qualification_id, worker) order by position),
    array_agg(distinct definition_id)
  into requested, definition_ids from choices;
  if (select count(distinct value) from jsonb_array_elements(requested)) <> num_candidates then
    raise exception 'Select distinct comparison candidates.' using errcode = '22023';
  end if;

  canonical_request := encode(sha256(convert_to(jsonb_build_array(
    'wallie-benchmark-experiment-axes/v1', p_suite_revision_id, p_policy_revision_id, p_repetitions,
    p_seed, p_timeout_ms, requested)::text, 'UTF8')), 'hex');
  select frozen.* into experiment from public.factory_benchmark_experiments frozen
  where (frozen.workspace_id, frozen.factory_id, frozen.id) = (p_workspace_id, p_factory_id, p_experiment_id);
  if found then
    if (experiment.created_by, experiment.request_digest) is distinct from (p_actor_user_id, canonical_request) then
      raise exception 'The experiment identity already refers to different inputs.' using errcode = 'PT409';
    end if;
    return internal.benchmark_experiment_receipt(experiment);
  end if;
  perform internal.assert_factory_accepts_work(p_workspace_id, p_factory_id);
  select policy.* into selected_policy from public.factory_benchmark_replay_policy_revisions policy
  where (policy.workspace_id, policy.factory_id, policy.id) = (p_workspace_id, p_factory_id, p_policy_revision_id)
    and not exists (select 1 from internal.factory_benchmark_replay_revocations revoked
      where revoked.policy_revision_id = policy.id);
  if not found then raise exception 'The replay policy revision is unavailable in this factory.' using errcode = 'PT422'; end if;

  select jsonb_agg(to_jsonb(profile) || jsonb_build_object('position', choice.position)
      || case when profile.worker_runtime = 'workerd' then jsonb_build_object('live_connection_id', (
        select connection.id from internal.factory_benchmark_inference_connections connection
        where (connection.workspace_id,connection.factory_id,connection.sandbox_connection_revision) =
          (p_workspace_id,p_factory_id,profile.sandbox_connection_revision) and connection.revoked_at is null
          and connection.provider_id = internal.benchmark_inference_provider_for_model_key(profile.model_key)
      )) else '{}'::jsonb end)
      filter (where profile.unavailable_reason is null),
    min(profile.unavailable_reason)
  into resolved, unavailable_reason from internal.factory_benchmark_axis_profiles(p_workspace_id, p_factory_id, p_suite_revision_id, definition_ids) profile
  join jsonb_array_elements(requested) with ordinality as choice(value, position)
    on (profile.definition_id, profile.id, profile.worker_runtime) =
      ((choice.value->>0)::uuid, (choice.value->>1)::uuid, choice.value->>2);
  if coalesce(jsonb_array_length(resolved), 0) <> num_candidates then
    raise exception '%', coalesce(unavailable_reason, 'A candidate lacks a current compatible capability check.') using errcode = 'PT422';
  end if;

  select count(*), count(*) filter (where task.replay_eligibility = 'eligible')
  into num_tasks, num_eligible from public.factory_benchmark_suite_members member
  join public.factory_benchmark_task_revisions task on (task.workspace_id, task.factory_id, task.task_id, task.id) =
    (member.workspace_id, member.factory_id, member.task_id, member.task_revision_id)
  where (member.workspace_id, member.factory_id, member.suite_revision_id) =
    (p_workspace_id, p_factory_id, p_suite_revision_id);
  num_trials := num_tasks::bigint * num_candidates * p_repetitions;
  if num_trials not between 1 and 10000 then
    raise exception 'The frozen experiment requires between 1 and 10000 planned trials.' using errcode = 'PT422';
  end if;

  insert into public.factory_benchmark_experiments (
    id, workspace_id, factory_id, suite_revision_id, policy_revision_id, policy_digest, repetitions, seed, timeout_ms,
    task_count, candidate_count, expected_trial_count, materialized_trial_count, eligible_trial_count,
    ineligible_trial_count, request_digest, created_by
  ) values (
    p_experiment_id, p_workspace_id, p_factory_id, p_suite_revision_id, p_policy_revision_id, selected_policy.policy_digest,
    p_repetitions, p_seed, p_timeout_ms, num_tasks, num_candidates, num_trials, num_trials,
    num_eligible * num_candidates * p_repetitions, num_trials - num_eligible * num_candidates * p_repetitions,
    canonical_request, p_actor_user_id
  ) returning * into experiment;

  insert into public.factory_benchmark_experiment_candidates (
    workspace_id, factory_id, experiment_id, candidate_key, definition_revision_id, definition_digest,
    harness, model, sandbox_provider, worker_runtime, qualification_id, canonical_model_key,
    sandbox_connection_revision, toolchain, toolchain_digest, comparison_position, live_inference_connection_revision
  )
  select p_workspace_id, p_factory_id, p_experiment_id,
    encode(sha256(convert_to(jsonb_build_array('wallie-benchmark-candidate-axes/v1', candidate.config - 'position')::text, 'UTF8')), 'hex'),
    (candidate.config->>'definition_id')::uuid, candidate.config->>'definition_digest', candidate.config->>'harness',
    candidate.config->>'harness_model', candidate.config->>'sandbox_provider', candidate.config->>'worker_runtime',
    (candidate.config->>'id')::uuid, candidate.config->>'model_key',
    (candidate.config->>'sandbox_connection_revision')::uuid, candidate.config->>'toolchain',
    candidate.config->>'toolchain_digest', (candidate.config->>'position')::integer, (candidate.config->>'live_connection_id')::uuid
  from jsonb_array_elements(resolved) candidate(config);

  with suite_members as (
    select member.task_id, member.task_revision_id, task.replay_eligibility, task.eligibility_reason,
      row_number() over (order by member.task_id) - 1 as task_index
    from public.factory_benchmark_suite_members member
    join public.factory_benchmark_task_revisions task on (task.workspace_id, task.factory_id, task.task_id, task.id) =
      (member.workspace_id, member.factory_id, member.task_id, member.task_revision_id)
    where (member.workspace_id, member.factory_id, member.suite_revision_id) =
      (p_workspace_id, p_factory_id, p_suite_revision_id)
  )
  insert into public.factory_benchmark_experiment_trials (
    trial_id, workspace_id, factory_id, experiment_id, task_id, task_revision_id, candidate_key, repetition,
    seed, timeout_ms, replay_eligibility, eligibility_reason
  )
  select internal.benchmark_experiment_trial_id(p_workspace_id, p_factory_id, p_experiment_id, member.task_revision_id,
      candidate.candidate_key, run.repetition),
    p_workspace_id, p_factory_id, p_experiment_id, member.task_id, member.task_revision_id, candidate.candidate_key, run.repetition,
    ((p_seed::bigint + member.task_index * p_repetitions + run.repetition - 1) % 2147483648)::integer,
    p_timeout_ms, member.replay_eligibility, member.eligibility_reason
  from suite_members member
  cross join generate_series(1, p_repetitions) run(repetition)
  cross join public.factory_benchmark_experiment_candidates candidate
  where (candidate.workspace_id, candidate.factory_id, candidate.experiment_id) = (p_workspace_id, p_factory_id, p_experiment_id);
  get diagnostics num_inserted = row_count;
  if num_inserted <> experiment.expected_trial_count then
    raise exception 'The expected matrix did not materialize exactly.' using errcode = '23514';
  end if;
  return internal.benchmark_experiment_receipt(experiment);
end;
$function$;

CREATE OR REPLACE FUNCTION public.configure_factory_benchmark_live_schedule(p_workspace_id uuid, p_factory_id uuid, p_experiment_id uuid, p_actor_user_id uuid, p_inference_connection_revision uuid, p_execution_reserve_usd numeric, p_evaluation_reserve_usd numeric, p_budget_limit_usd numeric, p_factory_concurrency_limit integer, p_max_admitted_trials integer, p_runner_revision text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  schedule public.factory_benchmark_schedules;
  sandbox_revision uuid;
  expected_provider text;
  pinned_runner text;
begin
  perform internal.assert_checkpoint_publication_service();
  perform internal.assert_factory_manager(p_workspace_id,p_factory_id,p_actor_user_id);
  perform internal.assert_factory_accepts_work(p_workspace_id,p_factory_id);
  if not coalesce(p_budget_limit_usd between 0 and 1000000 and p_budget_limit_usd = round(p_budget_limit_usd,6),false)
    or not coalesce(p_execution_reserve_usd > 0 and p_execution_reserve_usd <= p_budget_limit_usd
      and p_execution_reserve_usd = round(p_execution_reserve_usd,6),false)
    or not coalesce(p_evaluation_reserve_usd between 0 and 1000000
      and p_evaluation_reserve_usd = round(p_evaluation_reserve_usd,6),false)
    or not coalesce(p_factory_concurrency_limit between 1 and 100,false)
    or not coalesce(p_max_admitted_trials between 1 and 10000,false)
  then raise exception 'Provide a valid live schedule with a positive per-trial reserve.' using errcode = '22023'; end if;
  -- The provider of the runner the caller names, else of the frozen candidates
  -- when they share one. Without either, the qualified provider only decides
  -- which refusal follows: no schedule without one-provider candidates.
  expected_provider := case when p_runner_revision is not null
    then internal.benchmark_inference_provider_for_runner(p_runner_revision)
    else coalesce((select min(internal.benchmark_inference_provider_for_model_key(candidate.canonical_model_key))
      from public.factory_benchmark_experiment_candidates candidate
      where (candidate.workspace_id,candidate.factory_id,candidate.experiment_id) = (p_workspace_id,p_factory_id,p_experiment_id)
      having count(distinct internal.benchmark_inference_provider_for_model_key(candidate.canonical_model_key)) = 1),
      internal.benchmark_inference_provider_for_runner(internal.qualified_benchmark_runner_revision())) end;
  pinned_runner := internal.benchmark_inference_runner_for_provider(expected_provider);
  select * into schedule from public.factory_benchmark_schedules existing
  where (existing.workspace_id,existing.factory_id,existing.experiment_id) =
    (p_workspace_id,p_factory_id,p_experiment_id) for update;
  if found then
    if (schedule.runner_revision,schedule.inference_connection_revision,schedule.execution_reserve_usd,
      schedule.evaluation_reserve_usd,schedule.budget_limit_usd,schedule.factory_concurrency_limit,schedule.max_admitted_trials)
      is distinct from (pinned_runner,p_inference_connection_revision,p_execution_reserve_usd,
        p_evaluation_reserve_usd,p_budget_limit_usd,p_factory_concurrency_limit,p_max_admitted_trials)
    then raise exception 'The experiment already has a different schedule.' using errcode = 'PT409'; end if;
    return internal.factory_benchmark_schedule_snapshot(schedule);
  end if;
  select connection.sandbox_connection_revision into sandbox_revision
  from internal.factory_benchmark_inference_connections connection
  join public.workspace_vercel_sandbox_connections sandbox
    on (sandbox.workspace_id,sandbox.connection_revision,sandbox.status) =
      (connection.workspace_id,connection.sandbox_connection_revision,'connected')
  where (connection.workspace_id,connection.factory_id,connection.id) =
    (p_workspace_id,p_factory_id,p_inference_connection_revision) and connection.revoked_at is null
    and connection.provider_id = expected_provider;
  if not found then raise exception 'The pinned inference connection is unavailable.' using errcode = 'PT422'; end if;
  perform 1 from public.factory_benchmark_experiments experiment
  join public.factory_benchmark_replay_policy_revisions policy
    on (policy.workspace_id,policy.factory_id,policy.id,policy.policy_digest) =
      (experiment.workspace_id,experiment.factory_id,experiment.policy_revision_id,experiment.policy_digest)
  where (experiment.workspace_id,experiment.factory_id,experiment.id) = (p_workspace_id,p_factory_id,p_experiment_id)
    and policy.profile = 'blocked' and experiment.eligible_trial_count > 0
    and not exists (select 1 from internal.factory_benchmark_replay_revocations revoked
      where revoked.policy_revision_id = policy.id);
  if not found then raise exception 'A frozen eligible matrix and blocked replay policy are required.' using errcode = 'PT422'; end if;
  if exists (select 1 from public.factory_benchmark_experiment_candidates candidate
    where (candidate.workspace_id,candidate.factory_id,candidate.experiment_id) = (p_workspace_id,p_factory_id,p_experiment_id)
      and ((candidate.worker_runtime,candidate.live_inference_connection_revision,candidate.sandbox_connection_revision)
        is distinct from ('workerd',p_inference_connection_revision,sandbox_revision)
        or internal.benchmark_inference_provider_for_model_key(candidate.canonical_model_key) is distinct from expected_provider))
  then raise exception 'Every candidate must pin this live runner and connection.' using errcode = 'PT422'; end if;
  insert into public.factory_benchmark_schedules (
    workspace_id,factory_id,experiment_id,actor_user_id,runner_revision,sandbox_connection_revision,
    task_fixtures,execution_reserve_usd,evaluation_reserve_usd,budget_limit_usd,factory_concurrency_limit,
    max_admitted_trials,inference_connection_revision
  ) values (
    p_workspace_id,p_factory_id,p_experiment_id,p_actor_user_id,pinned_runner,sandbox_revision,
    '{}'::jsonb,p_execution_reserve_usd,p_evaluation_reserve_usd,p_budget_limit_usd,p_factory_concurrency_limit,
    p_max_admitted_trials,p_inference_connection_revision
  ) returning * into schedule;
  return internal.factory_benchmark_schedule_snapshot(schedule);
end;
$function$;

CREATE OR REPLACE FUNCTION internal.admit_factory_benchmark_live_trial(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_trial_id uuid, p_task_revision_id uuid, p_policy_revision_id uuid, p_policy_digest text, p_candidate_key text, p_sandbox_connection_revision uuid, p_inference_connection_revision uuid)
 RETURNS factory_benchmark_trials
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  trial public.factory_benchmark_trials;
  actor_member_id uuid;
  task_revision public.factory_benchmark_task_revisions;
  input public.factory_benchmark_task_inputs;
  source public.sessions;
  source_run public.agent_runs;
  anchor public.pipeline_stages;
  manifest_stage_id uuid;
  candidate public.factory_benchmark_experiment_candidates;
  definition jsonb;
  internal_session_id uuid := gen_random_uuid();
  internal_job_id uuid := gen_random_uuid();
  internal_run_id uuid := gen_random_uuid();
  expected_provider text;
  candidate_runner text;
begin
  perform internal.assert_checkpoint_publication_service();
  actor_member_id := internal.assert_factory_manager(p_workspace_id, p_factory_id, p_actor_user_id);
  if p_trial_id is null or coalesce(p_policy_digest !~ '^[a-f0-9]{64}$', true)
    or coalesce(p_candidate_key !~ '^[a-f0-9]{64}$', true) then
    raise exception 'Provide a trial identity and exact replay configuration pins.' using errcode = '22023';
  end if;
  -- Serialize a client-generated ID even if two different factories race to claim it.
  perform pg_advisory_xact_lock(hashtextextended(p_trial_id::text, 616));
  -- The frozen candidate's provider. Without a frozen cell for this identity
  -- the qualified provider only decides which refusal follows.
  expected_provider := coalesce((select internal.benchmark_inference_provider_for_model_key(frozen.canonical_model_key)
    from public.factory_benchmark_experiment_trials cell
    join public.factory_benchmark_experiment_candidates frozen using (workspace_id,factory_id,experiment_id,candidate_key)
    where (cell.trial_id,cell.candidate_key) = (p_trial_id,p_candidate_key)),
    internal.benchmark_inference_provider_for_runner(internal.qualified_benchmark_runner_revision()));
  candidate_runner := internal.benchmark_inference_runner_for_provider(expected_provider);
  select * into trial from public.factory_benchmark_trials existing where existing.id = p_trial_id;
  if found then
    if (trial.workspace_id, trial.factory_id, trial.actor_user_id, trial.task_revision_id, trial.policy_revision_id,
        trial.policy_digest, trial.effective_execution_digest, trial.sandbox_connection_revision,
        trial.inference_connection_revision, trial.runner_revision)
      is distinct from (p_workspace_id, p_factory_id, p_actor_user_id, p_task_revision_id, p_policy_revision_id,
        p_policy_digest, p_candidate_key, p_sandbox_connection_revision, p_inference_connection_revision,
        candidate_runner) then
      raise exception 'The trial identity already refers to different immutable inputs.' using errcode = 'PT409';
    end if;
    return trial;
  end if;

  perform public.assert_factory_benchmark_replay_access(p_workspace_id,p_factory_id,p_actor_user_id,p_task_revision_id);
  perform 1 from public.factory_benchmark_replay_policy_revisions policy
  where (policy.workspace_id,policy.factory_id,policy.id,policy.policy_digest,policy.profile) =
    (p_workspace_id,p_factory_id,p_policy_revision_id,p_policy_digest,'blocked')
    and not exists (select 1 from internal.factory_benchmark_replay_revocations revoked
      where revoked.policy_revision_id = policy.id);
  if not found then raise exception 'The blocked replay policy is unavailable.' using errcode = 'PT422'; end if;
  perform 1 from internal.factory_benchmark_inference_connections connection
  join public.workspace_vercel_sandbox_connections sandbox
    on (sandbox.workspace_id,sandbox.connection_revision,sandbox.status) =
      (connection.workspace_id,connection.sandbox_connection_revision,'connected')
  where (connection.workspace_id,connection.factory_id,connection.id,connection.sandbox_connection_revision) =
    (p_workspace_id,p_factory_id,p_inference_connection_revision,p_sandbox_connection_revision)
    and connection.revoked_at is null
    and connection.provider_id = expected_provider
    for share of connection,sandbox;
  if not found then raise exception 'The pinned inference profile is unavailable.' using errcode = 'PT422'; end if;
  select frozen.* into candidate from public.factory_benchmark_experiment_trials cell
  join public.factory_benchmark_experiment_candidates frozen using (workspace_id,factory_id,experiment_id,candidate_key)
  where (cell.workspace_id,cell.factory_id,cell.trial_id,cell.task_revision_id,cell.replay_eligibility,cell.candidate_key) =
    (p_workspace_id,p_factory_id,p_trial_id,p_task_revision_id,'eligible',p_candidate_key)
    and (frozen.worker_runtime,frozen.live_inference_connection_revision) = ('workerd',p_inference_connection_revision);
  if not found then raise exception 'The exact frozen live candidate is unavailable.' using errcode = 'PT422'; end if;
  select revision.definition_json::jsonb into definition from public.factory_definition_revisions revision
  where (revision.workspace_id,revision.factory_id,revision.id,revision.canonical_digest) =
    (p_workspace_id,p_factory_id,candidate.definition_revision_id,candidate.definition_digest);
  if not found then raise exception 'The frozen candidate definition is unavailable.' using errcode = 'PT422'; end if;
  select * into strict task_revision from public.factory_benchmark_task_revisions where id = p_task_revision_id;
  select * into strict input from public.factory_benchmark_task_inputs where task_id = task_revision.task_id;
  select * into strict source from public.sessions where id = input.source_session_id;
  select * into strict source_run from public.agent_runs where id = input.source_run_id;
  if input.checkout_sha is null then
    raise exception 'The trial requires an exact source checkout.' using errcode = 'PT422';
  end if;
  select manifest.stage_id into manifest_stage_id from public.session_attempt_manifests manifest
  where (manifest.workspace_id, manifest.session_id, manifest.run_id, manifest.job_id, manifest.attempt_count) =
    (input.workspace_id, input.source_session_id, input.source_run_id, input.source_job_id, input.source_attempt_count);
  if manifest_stage_id is not null and source_run.stage_id is not null
    and manifest_stage_id <> source_run.stage_id then
    raise exception 'The original trial stage does not match its attempt provenance.' using errcode = 'PT422';
  end if;
  select stage.* into anchor from public.pipeline_stages stage
  where (stage.workspace_id, stage.pipeline_id) = (source.workspace_id, source.pipeline_id)
    and stage.id = coalesce(manifest_stage_id, source_run.stage_id);
  if not found or definition->>'pipelineId' is distinct from source.pipeline_id::text
    or definition->>'repositoryId' is distinct from input.repository_id::text
    or not exists (select 1 from jsonb_array_elements(definition->'stages') stage where stage->>'id' = anchor.id::text)
    or exists (select 1 from jsonb_array_elements_text(coalesce(definition->'skillIds','[]'::jsonb)) selected_skill(id)
      where not exists (select 1 from public.factory_skill_revisions skill
        where (skill.workspace_id,skill.factory_id,skill.id::text) = (p_workspace_id,p_factory_id,selected_skill.id)
          and skill.revoked_at is null))
  then raise exception 'The candidate cannot replay the exact captured stage and repository.' using errcode = 'PT422'; end if;

  insert into public.sessions (
    id, workspace_id, factory_id, number, title, creator_member_id, pipeline_id, current_stage_id,
    phase_status, execution_purpose, factory_definition_provenance, factory_definition_revision_id,
    execution_policy_revision_id
  ) values (
    internal_session_id, p_workspace_id, p_factory_id, nextval('internal.factory_benchmark_session_number'),
    'Benchmark trial', actor_member_id, source.pipeline_id, anchor.id, 'in_progress', 'benchmark',
    'pinned', candidate.definition_revision_id, (definition->>'executionPolicyRevisionId')::uuid
  );
  insert into public.agent_jobs (
    id, workspace_id, session_id, requested_by_member_id, stage_id, stage_slug, stage_name, trigger_type
  ) values (
    internal_job_id, p_workspace_id, internal_session_id, actor_member_id, anchor.id, anchor.slug, anchor.name, 'manual_run'
  );
  insert into public.agent_runs (
    id, workspace_id, session_id, agent_job_id, triggered_by_member_id, stage_id, stage_slug, stage_name,
    run_type, model_provider, model_name
  ) values (
    internal_run_id, p_workspace_id, internal_session_id, internal_job_id, actor_member_id, anchor.id, anchor.slug, anchor.name,
    'project', 'benchmark', candidate_runner
  );
  insert into public.factory_benchmark_trials (
    id, workspace_id, factory_id, actor_user_id, task_id, task_revision_id, policy_revision_id, policy_digest,
    sandbox_connection_revision, session_id, job_id, run_id, runner_revision, inference_connection_revision,
    effective_execution_digest
  ) values (
    p_trial_id, p_workspace_id, p_factory_id, p_actor_user_id, task_revision.task_id, p_task_revision_id,
    p_policy_revision_id, p_policy_digest, p_sandbox_connection_revision,
    internal_session_id, internal_job_id, internal_run_id, candidate_runner, p_inference_connection_revision,
    p_candidate_key
  ) returning * into trial;
  return trial;
end;
$function$;

CREATE OR REPLACE FUNCTION public.start_factory_benchmark_live_trial(p_job_id uuid, p_attempt_count integer, p_deadline_at timestamp with time zone, p_worker_runtime text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  trial public.factory_benchmark_trials;
  candidate public.factory_benchmark_experiment_candidates;
  connection internal.factory_benchmark_inference_connections;
  timeout_ms integer;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_worker_runtime is distinct from 'workerd' or p_attempt_count is distinct from 1 or not exists (
    select 1 from public.worker_dispatches dispatch
    where (dispatch.job_id,dispatch.attempt_count) = (p_job_id,p_attempt_count)
      and dispatch.execution_started_at is not null and dispatch.deadline_at > clock_timestamp()
  ) then return null; end if;
  select queued.* into trial from public.factory_benchmark_trials queued
  where (queued.job_id,queued.status) = (p_job_id,'queued') and internal.is_live_benchmark_runner(queued.runner_revision);
  if not found then return null; end if;
  select frozen.* into candidate
  from public.factory_benchmark_experiment_trials cell
  join public.factory_benchmark_experiment_candidates frozen using (workspace_id,factory_id,experiment_id,candidate_key)
  where cell.trial_id = trial.id and frozen.worker_runtime = p_worker_runtime
    and (frozen.live_inference_connection_revision,frozen.candidate_key) =
      (trial.inference_connection_revision,trial.effective_execution_digest)
    and internal.benchmark_inference_runner_for_model_key(frozen.canonical_model_key) = trial.runner_revision;
  if not found then return null; end if;
  select key.* into connection from internal.factory_benchmark_inference_connections key
  join public.workspace_vercel_sandbox_connections sandbox
    on (sandbox.workspace_id,sandbox.connection_revision,sandbox.status) =
      (key.workspace_id,key.sandbox_connection_revision,'connected')
  where key.id = trial.inference_connection_revision and key.revoked_at is null
    and key.provider_id = internal.benchmark_inference_provider_for_runner(trial.runner_revision);
  if not found then return null; end if;
  select cell.timeout_ms into timeout_ms from public.factory_benchmark_experiment_trials cell where cell.trial_id = trial.id;
  trial := internal.start_factory_benchmark_trial(p_job_id,p_attempt_count,
    least(p_deadline_at,clock_timestamp() + timeout_ms * interval '1 millisecond'));
  if trial.id is null then return null; end if;
  return jsonb_build_object(
    'runnerRevision',trial.runner_revision,
    'identity',jsonb_build_object('trialId',trial.id,'jobId',trial.job_id,'runId',trial.run_id,
      'workspaceId',trial.workspace_id,'factoryId',trial.factory_id,'sessionId',trial.session_id,
      'actorUserId',trial.actor_user_id,'attemptCount',trial.attempt_count),
    'deadlineAt',trial.deadline_at,'taskRevisionId',trial.task_revision_id,'policyRevisionId',trial.policy_revision_id,
    'policyDigest',trial.policy_digest,'workerRuntime',candidate.worker_runtime,
    'sandboxConnectionRevision',trial.sandbox_connection_revision,'inferenceConnectionRevision',connection.id,
    'candidate',jsonb_build_object('definitionRevisionId',candidate.definition_revision_id,
      'definitionDigest',candidate.definition_digest,'effectiveExecutionDigest',trial.effective_execution_digest,
      'qualificationId',candidate.qualification_id,'harness',candidate.harness,'nativeModel',candidate.model,
      'upstreamModel',split_part(candidate.canonical_model_key,'/',2),
      'toolchain',jsonb_build_object('image',connection.profile->>'image',
        'cliVersion',connection.profile->candidate.harness->>'cliVersion',
        'cliDigest',connection.profile->candidate.harness->>'cliDigest'))
  );
end;
$function$;

CREATE OR REPLACE FUNCTION internal.lock_live_factory_benchmark_trial(p_trial_id uuid, p_job_id uuid, p_run_id uuid, p_attempt_count integer)
 RETURNS public.factory_benchmark_trials
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare trial public.factory_benchmark_trials;
begin
  trial := internal.lock_factory_benchmark_trial(p_trial_id, p_job_id);
  if trial.id is null or not coalesce(internal.is_live_benchmark_runner(trial.runner_revision),false)
    or (trial.run_id,trial.attempt_count,trial.status) is distinct from (p_run_id,p_attempt_count,'running')
    or trial.deadline_at <= clock_timestamp()
    or not exists (select 1 from public.agent_jobs job where job.id = p_job_id
      and job.attempt_count = p_attempt_count and job.status in ('started','running'))
    or not exists (select 1 from public.agent_runs run where run.id = p_run_id
      and run.attempt_count = p_attempt_count and run.status = 'running')
  then return null; end if;
  return trial;
end;
$function$;

CREATE OR REPLACE FUNCTION public.finish_factory_benchmark_live_trial(p_trial_id uuid, p_job_id uuid, p_attempt_count integer, p_run_id uuid, p_result jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  trial public.factory_benchmark_trials;
  inference internal.factory_benchmark_inference_receipts;
  binding internal.factory_benchmark_live_sandbox_bindings;
  upload public.workspace_resource_operations;
  checkpoint_path text;
  supplied_result_digest text;
  evidence jsonb;
  input_commit text := p_result#>>'{input,commitSha}';
  input_tree text := p_result#>>'{input,treeSha}';
  output_commit text := p_result#>>'{output,commitSha}';
  output_tree text := p_result#>>'{output,treeSha}';
  artifact text := p_result#>>'{output,artifactMarkdown}';
  bundle_sha text := p_result#>>'{output,checkpoint,sha256}';
begin
  perform internal.assert_checkpoint_publication_service();
  if jsonb_typeof(p_result) is distinct from 'object' or octet_length(p_result::text) > 1600000
    or jsonb_typeof(p_result->'input') is distinct from 'object'
    or jsonb_typeof(p_result->'output') is distinct from 'object'
    or jsonb_typeof(p_result#>'{output,checkpoint}') is distinct from 'object'
  then raise exception 'The live trial output must be a bounded result object.' using errcode = '22023'; end if;
  if p_result - array['input','output','inferenceReceiptId'] <> '{}'::jsonb
    or (p_result->'input') - array['restorationReceiptSha256','inputBundleSha256','commitSha',
        'treeSha','replayPromptSha256','rendererRevision'] <> '{}'::jsonb
    or (p_result->'output') - array['artifactMarkdown','commitSha','treeSha','validation','checkpoint'] <> '{}'::jsonb
    or (p_result#>'{output,checkpoint}') - array['kind','sha256','storagePath','uploadOperationId'] <> '{}'::jsonb
    or jsonb_typeof(p_result#>'{output,artifactMarkdown}') is distinct from 'string'
    or not coalesce(octet_length(artifact) between 1 and 262144,false) or nullif(btrim(artifact),'') is null
    or not coalesce(pg_input_is_valid(p_result->>'inferenceReceiptId','uuid'),false)
    or not coalesce(pg_input_is_valid(p_result#>>'{output,checkpoint,uploadOperationId}','uuid'),false)
    or p_result#>>'{output,checkpoint,kind}' is distinct from 'bundle'
    or p_result#>'{input,rendererRevision}' is distinct from '1'::jsonb
    or not coalesce(bundle_sha ~ '^[a-f0-9]{64}$',false)
    or exists (select 1 from unnest(array[input_commit,input_tree,output_commit,output_tree]) sha(value)
      where not coalesce(value ~ '^[a-f0-9]{40}$',false))
    or output_commit = input_commit or output_tree = input_tree
  then raise exception 'The live trial output is invalid.' using errcode = '22023'; end if;
  evidence := p_result#>'{output,validation}';
  if evidence is distinct from jsonb_build_object(
    'version',1,'key','qualified-replay-source','status','passed','commitSha',output_commit,'treeSha',output_tree)
  then raise exception 'Validation does not match the produced commit and tree.' using errcode = '23514'; end if;
  supplied_result_digest := encode(sha256(convert_to(p_result::text,'UTF8')),'hex');
  select * into trial from public.factory_benchmark_trials current
  where (current.id,current.job_id,current.run_id,current.attempt_count) =
    (p_trial_id,p_job_id,p_run_id,p_attempt_count) and internal.is_live_benchmark_runner(current.runner_revision);
  if not found or trial.status not in ('running','success') then return false; end if;
  if trial.status = 'success' then
    return exists (select 1 from public.factory_benchmark_trial_results saved
      where (saved.trial_id,saved.result_digest) = (trial.id,supplied_result_digest));
  end if;
  perform public.assert_factory_benchmark_replay_access(
    trial.workspace_id,trial.factory_id,trial.actor_user_id,trial.task_revision_id);
  trial := internal.lock_factory_benchmark_trial(p_trial_id,p_job_id);
  if trial.status = 'success' then
    return exists (select 1 from public.factory_benchmark_trial_results saved
      where (saved.trial_id,saved.result_digest) = (trial.id,supplied_result_digest));
  end if;
  trial := internal.lock_live_factory_benchmark_trial(p_trial_id,p_job_id,p_run_id,p_attempt_count);
  if trial.id is null then return false; end if;
  if not exists (select 1 from public.factory_benchmark_task_inputs input
    where (input.workspace_id,input.factory_id,input.task_id,input.checkout_sha) =
      (trial.workspace_id,trial.factory_id,trial.task_id,input_commit))
    or exists (select 1 from internal.factory_benchmark_replay_revocations revoked
      where revoked.policy_revision_id = trial.policy_revision_id)
  then raise exception 'The exact replay input or policy is unavailable.' using errcode = '23514'; end if;
  select * into binding from internal.factory_benchmark_live_sandbox_bindings current
  where current.trial_id = trial.id and current.ready_at is not null and current.closed_at is not null
    and (current.restoration_receipt_sha256,current.input_bundle_sha256,current.replay_prompt_sha256) =
      (p_result#>>'{input,restorationReceiptSha256}',p_result#>>'{input,inputBundleSha256}',p_result#>>'{input,replayPromptSha256}');
  if not found then raise exception 'The live trial input does not match the opened replay.' using errcode = '23514'; end if;
  select * into inference from internal.factory_benchmark_inference_receipts receipt
  where (receipt.id,receipt.trial_id) = ((p_result->>'inferenceReceiptId')::uuid,trial.id);
  if not found then raise exception 'The provider evidence is unavailable.' using errcode = '23514'; end if;

  checkpoint_path := trial.workspace_id::text || '/benchmark/' || trial.id::text || '/' || trial.run_id::text ||
    '/' || bundle_sha || '.bundle';
  if p_result#>>'{output,checkpoint,storagePath}' is distinct from checkpoint_path then
    raise exception 'The checkpoint path does not match the trial attempt.' using errcode = '23514';
  end if;
  select * into upload from public.workspace_resource_operations pending
  where (pending.id,pending.workspace_id,pending.kind,pending.storage_bucket,pending.resource_id) =
    ((p_result#>>'{output,checkpoint,uploadOperationId}')::uuid,trial.workspace_id,
     'upload','session-source-checkpoints',checkpoint_path) for update;
  if not found or upload.settled_at is not null or upload.recovery_after <= clock_timestamp() then
    raise exception 'The private checkpoint upload is unavailable.' using errcode = '23514';
  end if;
  perform 1 from storage.objects object
  where (object.bucket_id,object.name) = ('session-source-checkpoints',checkpoint_path)
    and object.metadata->>'mimetype' = 'application/octet-stream'
    and (object.metadata->>'size')::bigint > 0 for key share;
  if not found then raise exception 'The private checkpoint was not retained.' using errcode = '23514'; end if;
  if clock_timestamp() >= trial.deadline_at then return false; end if;

  insert into public.factory_benchmark_trial_results (
    trial_id,workspace_id,factory_id,run_id,replay_execution_id,inference_receipt_id,
    restoration_receipt_sha256,input_bundle_sha256,replay_prompt_sha256,renderer_revision,
    input_commit_sha,input_tree_sha,output_commit_sha,output_tree_sha,
    artifact_markdown,artifact_sha256,checkpoint_bundle_sha256,checkpoint_storage_path,validation,runtime,result_digest
  ) values (
    trial.id,trial.workspace_id,trial.factory_id,trial.run_id,trial.id,inference.id,
    binding.restoration_receipt_sha256,binding.input_bundle_sha256,binding.replay_prompt_sha256,'1',
    input_commit,input_tree,output_commit,output_tree,
    artifact,encode(sha256(convert_to(artifact,'UTF8')),'hex'),bundle_sha,checkpoint_path,evidence,'workerd',supplied_result_digest
  );
  update public.agent_runs set status = 'success',finished_at = clock_timestamp(),last_activity_at = clock_timestamp(),
    input_tokens = case when inference.unavailable_usage_count = 0 then inference.input_tokens end,
    output_tokens = case when inference.unavailable_usage_count = 0 then inference.output_tokens end,
    token_provenance = case when inference.unavailable_usage_count = 0 then 'measured' else 'unavailable' end,
    usage_recorded_at = clock_timestamp(),
    usage_unavailable_reason = case when inference.unavailable_usage_count <> 0
      then 'partial_provider_usage' else 'provider_did_not_report' end
  where id = p_run_id;
  if not public.complete_session_job_attempt(p_job_id,p_attempt_count,p_run_id) then
    raise exception 'The trial claim is no longer current.' using errcode = 'PT409';
  end if;
  update public.sessions set phase_status = 'approved' where id = trial.session_id;
  update public.factory_benchmark_trials set status = 'success',finished_at = clock_timestamp() where id = trial.id;
  perform public.settle_workspace_resource_operation(upload.id,true);
  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION public.begin_factory_benchmark_inference_request(p_team_id text, p_project_id text, p_signed_sandbox_id text, p_request_digest text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  trial public.factory_benchmark_trials;
  connection internal.factory_benchmark_inference_connections;
  expected_model text;
  request_id uuid;
begin
  perform internal.assert_checkpoint_publication_service();
  if not coalesce(p_request_digest ~ '^[a-f0-9]{64}$', false) then return null; end if;
  select run.* into trial from internal.factory_benchmark_live_sandbox_bindings binding
  join public.factory_benchmark_trials run on run.id = binding.trial_id
  where (binding.team_id,binding.project_id,binding.signed_sandbox_id) = (p_team_id,p_project_id,p_signed_sandbox_id);
  if not found then return null; end if;
  trial := internal.lock_live_factory_benchmark_trial(trial.id,trial.job_id,trial.run_id,trial.attempt_count);
  if trial.id is null then return null; end if;
  perform 1 from internal.factory_benchmark_live_sandbox_bindings binding
  where binding.trial_id = trial.id and binding.ready_at is not null and binding.closed_at is null
  for update;
  if not found or exists (select 1 from internal.factory_benchmark_replay_revocations revocation
    where revocation.policy_revision_id = trial.policy_revision_id) then return null; end if;
  select key.* into connection from internal.factory_benchmark_inference_connections key
  join public.workspace_vercel_sandbox_connections sandbox
  on (sandbox.workspace_id,sandbox.connection_revision,sandbox.status) =
    (key.workspace_id,key.sandbox_connection_revision,'connected')
  where (key.workspace_id,key.factory_id,key.id,key.sandbox_connection_revision) =
    (trial.workspace_id,trial.factory_id,trial.inference_connection_revision,trial.sandbox_connection_revision)
    and (sandbox.team_id,sandbox.project_id) = (p_team_id,p_project_id) and key.revoked_at is null
    and key.provider_id = internal.benchmark_inference_provider_for_runner(trial.runner_revision)
  for share of key;
  if not found then return null; end if;
  select split_part(candidate.canonical_model_key,'/',2) into expected_model
  from public.factory_benchmark_experiment_trials cell
  join public.factory_benchmark_experiment_candidates candidate
    using (workspace_id,factory_id,experiment_id,candidate_key)
  where cell.trial_id = trial.id and candidate.live_inference_connection_revision = connection.id
    and internal.benchmark_inference_provider_for_model_key(candidate.canonical_model_key) = connection.provider_id;
  if not found or expected_model = '' or (select count(*) from internal.factory_benchmark_inference_requests request
      where request.trial_id = trial.id) >= 40 then return null; end if;
  -- The request keeps its provider's pinning policy, so its evidence stays
  -- self-describing and the table can check pinned completions.
  insert into internal.factory_benchmark_inference_requests(trial_id,request_digest,expected_model,model_pinning)
  values (trial.id,p_request_digest,expected_model,(select provider.model_pinning
    from internal.benchmark_inference_providers provider where provider.provider_id = connection.provider_id))
  returning id into request_id;
  return jsonb_build_object('requestId',request_id,'deadlineAt',trial.deadline_at,
    'model',expected_model,'encryptedApiKey',connection.encrypted_api_key,'providerId',connection.provider_id);
end;
$function$;

revoke all on function public.configure_factory_benchmark_live_schedule(uuid,uuid,uuid,uuid,uuid,numeric,numeric,numeric,integer,integer,text)
  from public, anon, authenticated, service_role;
grant execute on function public.configure_factory_benchmark_live_schedule(uuid,uuid,uuid,uuid,uuid,numeric,numeric,numeric,integer,integer,text)
  to service_role;
