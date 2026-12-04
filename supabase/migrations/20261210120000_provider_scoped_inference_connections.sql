-- Scope benchmark inference connections to an inference provider without
-- changing behaviour.
--
-- A connection revision now belongs to one provider of the registry
-- (internal.benchmark_inference_providers). Every existing revision belongs
-- to the qualified provider. The "current connection" of a factory is current
-- per provider, revisions stay immutable, and every pin (frozen candidate,
-- schedule, trial) must name a revision of its runner's provider. Only one
-- provider is registered, so results, error codes and messages are unchanged.
--
-- On a populated table: ADD COLUMN without a default is a catalog-only change;
-- the backfill rewrites every existing row once; SET NOT NULL, the foreign key
-- and the replacement partial unique index each scan the table. All of it
-- runs in the migration's transaction under the ACCESS EXCLUSIVE lock taken by
-- ALTER TABLE, so a concurrent configure or pin waits for the commit and then
-- runs the replaced functions below. Existing rows already satisfy the
-- per-provider index because they satisfied the per-factory one.

alter table internal.factory_benchmark_inference_connections add column provider_id text;
update internal.factory_benchmark_inference_connections
set provider_id = internal.benchmark_inference_provider_for_runner(internal.qualified_benchmark_runner_revision());
alter table internal.factory_benchmark_inference_connections
  alter column provider_id set not null,
  add constraint factory_benchmark_inference_connections_provider_fkey
    foreign key (provider_id) references internal.benchmark_inference_providers(provider_id);
comment on column internal.factory_benchmark_inference_connections.provider_id is
  'Inference provider this immutable revision authenticates to. Pins must match their runner''s provider.';

drop index internal.factory_benchmark_active_inference_connection_idx;
create unique index factory_benchmark_active_inference_connection_idx
  on internal.factory_benchmark_inference_connections(workspace_id, factory_id, provider_id)
  where revoked_at is null;

-- PostgREST cannot choose between overloads that differ only by a defaulted
-- argument, so the provider argument replaces the old signatures. A null
-- provider (an older caller) means the qualified provider.
drop function public.configure_factory_benchmark_inference_connection(uuid,uuid,uuid,text,jsonb);
create function public.configure_factory_benchmark_inference_connection(
  p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid,
  p_encrypted_api_key text, p_profile jsonb, p_provider_id text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  current_connection uuid;
  saved internal.factory_benchmark_inference_connections;
  selected_provider text := coalesce(p_provider_id,
    internal.benchmark_inference_provider_for_runner(internal.qualified_benchmark_runner_revision()));
begin
  perform internal.assert_checkpoint_publication_service();
  perform internal.assert_factory_manager(p_workspace_id, p_factory_id, p_actor_user_id);
  perform internal.assert_factory_accepts_work(p_workspace_id, p_factory_id);
  if not exists (select 1 from internal.benchmark_inference_providers registered
    where registered.provider_id = selected_provider) then
    raise exception 'The benchmark inference provider is not registered.' using errcode = '22023';
  end if;
  if not coalesce(length(p_encrypted_api_key) between 1 and 8192, false)
    or jsonb_typeof(p_profile) is distinct from 'object'
    or octet_length(p_profile::text) > 8192
    or not coalesce(p_profile->>'image' ~ '^vcr[.]vercel[.]com/[a-zA-Z0-9/_.-]+@sha256:[a-f0-9]{64}$', false)
    or exists (
      select 1 from unnest(array['codex','opencode']) harness(name)
      where not coalesce(p_profile->harness.name->>'cliVersion' ~ '^[0-9]+[.][0-9]+[.][0-9]+([-+][a-zA-Z0-9.-]+)?$', false)
        or not coalesce(p_profile->harness.name->>'cliDigest' ~ '^[a-f0-9]{64}$', false)
    ) then raise exception 'The benchmark inference connection is invalid.' using errcode = '22023'; end if;
  select connection.connection_revision into current_connection
  from public.workspace_vercel_sandbox_connections connection
  where connection.workspace_id = p_workspace_id and connection.status = 'connected' for share;
  if not found then raise exception 'A connected Vercel Sandbox project is required.' using errcode = 'PT422'; end if;
  update internal.factory_benchmark_inference_connections connection set revoked_at = clock_timestamp()
  where (connection.workspace_id, connection.factory_id, connection.provider_id) =
    (p_workspace_id, p_factory_id, selected_provider)
    and connection.revoked_at is null;
  insert into internal.factory_benchmark_inference_connections (
    workspace_id, factory_id, provider_id, sandbox_connection_revision, encrypted_api_key, profile, created_by
  ) values (p_workspace_id, p_factory_id, selected_provider, current_connection, p_encrypted_api_key, p_profile,
    p_actor_user_id)
  returning * into saved;
  return jsonb_build_object('id', saved.id, 'providerId', saved.provider_id,
    'sandboxConnectionRevision', saved.sandbox_connection_revision,
    'profile', saved.profile, 'createdAt', saved.created_at);
end;
$$;

drop function public.read_factory_benchmark_inference_connection(uuid,uuid,uuid);
create function public.read_factory_benchmark_inference_connection(
  p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_provider_id text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  selected_provider text := coalesce(p_provider_id,
    internal.benchmark_inference_provider_for_runner(internal.qualified_benchmark_runner_revision()));
begin
  perform internal.assert_checkpoint_publication_service();
  perform internal.assert_factory_manager(p_workspace_id, p_factory_id, p_actor_user_id);
  if not exists (select 1 from internal.benchmark_inference_providers registered
    where registered.provider_id = selected_provider) then
    raise exception 'The benchmark inference provider is not registered.' using errcode = '22023';
  end if;
  return (select jsonb_build_object('id', connection.id, 'providerId', connection.provider_id,
    'sandboxConnectionRevision', connection.sandbox_connection_revision, 'profile', connection.profile,
    'createdAt', connection.created_at)
    from internal.factory_benchmark_inference_connections connection
    where (connection.workspace_id, connection.factory_id, connection.provider_id) =
      (p_workspace_id, p_factory_id, selected_provider)
      and connection.revoked_at is null);
end;
$$;

revoke all on function
  public.configure_factory_benchmark_inference_connection(uuid,uuid,uuid,text,jsonb,text),
  public.read_factory_benchmark_inference_connection(uuid,uuid,uuid,text)
  from public, anon, authenticated, service_role;
grant execute on function
  public.configure_factory_benchmark_inference_connection(uuid,uuid,uuid,text,jsonb,text),
  public.read_factory_benchmark_inference_connection(uuid,uuid,uuid,text)
  to service_role;

-- Each definition below is the live one with only a provider condition added
-- (and, for the relay permit, the provider reported). Signatures, volatility,
-- security and grants are unchanged.
--
-- Pin sites: a frozen live candidate, a live schedule and an admitted live
-- trial may pin only a revision of the qualified live runner's provider; any
-- other revision is "unavailable" exactly like a revoked one.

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
    encode(sha256(convert_to(jsonb_build_array(internal.qualified_benchmark_runner_revision(),node.toolchain_digest,
      connection.id,connection.profile->>'image',connection.profile->node.harness)::text,'UTF8')),'hex'),
    coalesce(node.unavailable_reason,case when split_part(node.toolchain,' ',2) is distinct from
      connection.profile->node.harness->>'cliVersion'
      then 'The checked CLI version differs from the managed replay image.' end)
  from node_profiles node
  join internal.factory_benchmark_inference_connections connection
    on (connection.workspace_id,connection.factory_id,connection.sandbox_connection_revision) =
      (p_workspace_id,p_factory_id,node.sandbox_connection_revision)
    and connection.revoked_at is null
    and connection.provider_id = internal.benchmark_inference_provider_for_runner(internal.qualified_benchmark_runner_revision())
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
          and connection.provider_id = internal.benchmark_inference_provider_for_runner(internal.qualified_benchmark_runner_revision())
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

CREATE OR REPLACE FUNCTION public.configure_factory_benchmark_live_schedule(p_workspace_id uuid, p_factory_id uuid, p_experiment_id uuid, p_actor_user_id uuid, p_inference_connection_revision uuid, p_execution_reserve_usd numeric, p_evaluation_reserve_usd numeric, p_budget_limit_usd numeric, p_factory_concurrency_limit integer, p_max_admitted_trials integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  schedule public.factory_benchmark_schedules;
  sandbox_revision uuid;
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
  select * into schedule from public.factory_benchmark_schedules existing
  where (existing.workspace_id,existing.factory_id,existing.experiment_id) =
    (p_workspace_id,p_factory_id,p_experiment_id) for update;
  if found then
    if (schedule.runner_revision,schedule.inference_connection_revision,schedule.execution_reserve_usd,
      schedule.evaluation_reserve_usd,schedule.budget_limit_usd,schedule.factory_concurrency_limit,schedule.max_admitted_trials)
      is distinct from (internal.qualified_benchmark_runner_revision(),p_inference_connection_revision,p_execution_reserve_usd,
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
    and connection.provider_id = internal.benchmark_inference_provider_for_runner(internal.qualified_benchmark_runner_revision());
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
      and (candidate.worker_runtime,candidate.live_inference_connection_revision,candidate.sandbox_connection_revision)
        is distinct from ('workerd',p_inference_connection_revision,sandbox_revision))
  then raise exception 'Every candidate must pin this live runner and connection.' using errcode = 'PT422'; end if;
  insert into public.factory_benchmark_schedules (
    workspace_id,factory_id,experiment_id,actor_user_id,runner_revision,sandbox_connection_revision,
    task_fixtures,execution_reserve_usd,evaluation_reserve_usd,budget_limit_usd,factory_concurrency_limit,
    max_admitted_trials,inference_connection_revision
  ) values (
    p_workspace_id,p_factory_id,p_experiment_id,p_actor_user_id,internal.qualified_benchmark_runner_revision(),sandbox_revision,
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
begin
  perform internal.assert_checkpoint_publication_service();
  actor_member_id := internal.assert_factory_manager(p_workspace_id, p_factory_id, p_actor_user_id);
  if p_trial_id is null or coalesce(p_policy_digest !~ '^[a-f0-9]{64}$', true)
    or coalesce(p_candidate_key !~ '^[a-f0-9]{64}$', true) then
    raise exception 'Provide a trial identity and exact replay configuration pins.' using errcode = '22023';
  end if;
  -- Serialize a client-generated ID even if two different factories race to claim it.
  perform pg_advisory_xact_lock(hashtextextended(p_trial_id::text, 616));
  select * into trial from public.factory_benchmark_trials existing where existing.id = p_trial_id;
  if found then
    if (trial.workspace_id, trial.factory_id, trial.actor_user_id, trial.task_revision_id, trial.policy_revision_id,
        trial.policy_digest, trial.effective_execution_digest, trial.sandbox_connection_revision,
        trial.inference_connection_revision, trial.runner_revision)
      is distinct from (p_workspace_id, p_factory_id, p_actor_user_id, p_task_revision_id, p_policy_revision_id,
        p_policy_digest, p_candidate_key, p_sandbox_connection_revision, p_inference_connection_revision,
        internal.qualified_benchmark_runner_revision()) then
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
    and connection.provider_id = internal.benchmark_inference_provider_for_runner(internal.qualified_benchmark_runner_revision())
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
    'project', 'benchmark', internal.qualified_benchmark_runner_revision()
  );
  insert into public.factory_benchmark_trials (
    id, workspace_id, factory_id, actor_user_id, task_id, task_revision_id, policy_revision_id, policy_digest,
    sandbox_connection_revision, session_id, job_id, run_id, runner_revision, inference_connection_revision,
    effective_execution_digest
  ) values (
    p_trial_id, p_workspace_id, p_factory_id, p_actor_user_id, task_revision.task_id, p_task_revision_id,
    p_policy_revision_id, p_policy_digest, p_sandbox_connection_revision,
    internal_session_id, internal_job_id, internal_run_id, internal.qualified_benchmark_runner_revision(), p_inference_connection_revision,
    p_candidate_key
  ) returning * into trial;
  return trial;
end;
$function$;

-- Read sites that hand a pinned revision to a runner or the relay re-check
-- that the revision belongs to the trial's runner provider and fail closed
-- (null) otherwise. The relay permit reports the provider so the relay can
-- compare it with the provider it is relaying for.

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
  where (queued.job_id,queued.runner_revision,queued.status) = (p_job_id,internal.qualified_benchmark_runner_revision(),'queued');
  if not found then return null; end if;
  select frozen.* into candidate
  from public.factory_benchmark_experiment_trials cell
  join public.factory_benchmark_experiment_candidates frozen using (workspace_id,factory_id,experiment_id,candidate_key)
  where cell.trial_id = trial.id and frozen.worker_runtime = p_worker_runtime
    and (frozen.live_inference_connection_revision,frozen.candidate_key) =
      (trial.inference_connection_revision,trial.effective_execution_digest);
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
  where cell.trial_id = trial.id and candidate.live_inference_connection_revision = connection.id;
  if not found or expected_model = '' or (select count(*) from internal.factory_benchmark_inference_requests request
      where request.trial_id = trial.id) >= 40 then return null; end if;
  insert into internal.factory_benchmark_inference_requests(trial_id,request_digest,expected_model)
  values (trial.id,p_request_digest,expected_model) returning id into request_id;
  return jsonb_build_object('requestId',request_id,'deadlineAt',trial.deadline_at,
    'model',expected_model,'encryptedApiKey',connection.encrypted_api_key,'providerId',connection.provider_id);
end;
$function$;
