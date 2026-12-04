-- Make the database provider-aware for benchmark live inference without
-- changing behaviour.
--
-- Upstream-provider facts that SQL used to spell as literals (the live runner
-- revision, the dated model id pattern and the canonical model key prefix)
-- now live in one registry table. The TypeScript registry in
-- src/lib/factory-benchmarks/inference-providers.ts holds the same facts, and
-- the parity tests keep the two equal. Only `openai` exists, so every result,
-- error code and message is unchanged.

create table internal.benchmark_inference_providers (
  -- Also the canonical model key prefix: `<provider_id>/<upstream model id>`.
  provider_id text primary key check (provider_id ~ '^[a-z][a-z0-9-]*$'),
  -- Pinned on live trials and schedules; never the recorded fixture runner.
  runner_revision text not null unique check (runner_revision <> 'recorded-fixture-v1'),
  -- Upstream model ids the provider accepts, as an anchored POSIX regex.
  model_id_pattern text not null check (model_id_pattern ~ '^\^.*\$$')
);
comment on table internal.benchmark_inference_providers is
  'Benchmark live-lane inference providers. Written only by migrations; mirrors the TypeScript registry.';

insert into internal.benchmark_inference_providers (provider_id, runner_revision, model_id_pattern)
values ('openai', 'openai-responses-v1', '^gpt-[a-z0-9.-]+-[0-9]{4}-[0-9]{2}-[0-9]{2}$');

revoke all on table internal.benchmark_inference_providers from public, anon, authenticated, service_role;

-- The runner revision the qualified live runner pins on new schedules, trials
-- and runs. Mirrors QUALIFIED_BENCHMARK_INFERENCE_PROVIDER in TypeScript.
create function internal.qualified_benchmark_runner_revision()
returns text language sql stable set search_path = '' as $$
  select provider.runner_revision from internal.benchmark_inference_providers provider
  where provider.provider_id = 'openai'
$$;

-- Whether a runner revision belongs to a live inference provider. Null for a
-- null revision, exactly like the `= '<revision>'` comparison it replaces.
create function internal.is_live_benchmark_runner(p_runner_revision text)
returns boolean language sql stable set search_path = '' as $$
  select p_runner_revision in (select provider.runner_revision from internal.benchmark_inference_providers provider)
$$;

create function internal.benchmark_inference_provider_for_runner(p_runner_revision text)
returns text language sql stable set search_path = '' as $$
  select provider.provider_id from internal.benchmark_inference_providers provider
  where provider.runner_revision = p_runner_revision
$$;

-- The provider of a canonical `provider/model` key, or null.
create function internal.benchmark_inference_provider_for_model_key(p_model_key text)
returns text language sql stable set search_path = '' as $$
  select provider.provider_id from internal.benchmark_inference_providers provider
  where strpos(p_model_key, '/') > 1 and provider.provider_id = split_part(p_model_key, '/', 1)
$$;

-- The canonical model key for a harness's native model id when it names a
-- dated model of a registered provider, else null. Codex passes the bare
-- upstream id; OpenCode passes the canonical `provider/model` key.
create function internal.benchmark_inference_harness_model_key(p_harness text, p_harness_model text)
returns text language sql stable set search_path = '' as $$
  select provider.provider_id || '/' || upstream.model
  from internal.benchmark_inference_providers provider
  cross join lateral (select case p_harness
    when 'codex' then p_harness_model
    when 'opencode' then case when strpos(p_harness_model, '/') > 1
      and split_part(p_harness_model, '/', 1) = provider.provider_id
      then substr(p_harness_model, strpos(p_harness_model, '/') + 1) end
  end as model) upstream
  where upstream.model ~ provider.model_id_pattern
  order by provider.provider_id
  limit 1
$$;

revoke all on function internal.qualified_benchmark_runner_revision() from public, anon, authenticated, service_role;
revoke all on function internal.is_live_benchmark_runner(text) from public, anon, authenticated, service_role;
revoke all on function internal.benchmark_inference_provider_for_runner(text) from public, anon, authenticated, service_role;
revoke all on function internal.benchmark_inference_provider_for_model_key(text) from public, anon, authenticated, service_role;
revoke all on function internal.benchmark_inference_harness_model_key(text, text)
  from public, anon, authenticated, service_role;

-- A CHECK cannot read the registry, and trials and schedules also carry the
-- recorded fixture runner, so an FK to the registry fits neither column. The
-- CHECKs keep the fixture branch and treat every other runner as live. This
-- trigger rejects a runner that is neither, with the SQLSTATE, constraint name
-- and message the CHECK raised before.
create function internal.require_registered_benchmark_runner()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.runner_revision is not null and new.runner_revision <> 'recorded-fixture-v1'
    and not internal.is_live_benchmark_runner(new.runner_revision) then
    raise exception 'new row for relation "%" violates check constraint "%"', tg_table_name, tg_argv[0]
      using errcode = 'check_violation', schema = tg_table_schema, table = tg_table_name, constraint = tg_argv[0];
  end if;
  return new;
end;
$$;
revoke all on function internal.require_registered_benchmark_runner() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from public.factory_benchmark_trials trial
      where trial.runner_revision <> 'recorded-fixture-v1' and not internal.is_live_benchmark_runner(trial.runner_revision))
    or exists (select 1 from public.factory_benchmark_schedules schedule
      where schedule.runner_revision <> 'recorded-fixture-v1'
        and not internal.is_live_benchmark_runner(schedule.runner_revision)) then
    raise exception 'A benchmark runner revision is not registered.' using errcode = '23514';
  end if;
end;
$$;

create trigger require_registered_benchmark_runner
before insert or update of runner_revision on public.factory_benchmark_trials
for each row execute function internal.require_registered_benchmark_runner('factory_benchmark_trial_runner_check');
create trigger require_registered_benchmark_runner
before insert or update of runner_revision on public.factory_benchmark_schedules
for each row execute function internal.require_registered_benchmark_runner('factory_benchmark_schedule_runner_check');

alter table public.factory_benchmark_trials
  drop constraint factory_benchmark_trial_runner_check,
  add constraint factory_benchmark_trial_runner_check check (
    (runner_revision = 'recorded-fixture-v1' and fixture_key is not null and fixture_revision_id is not null
      and inference_connection_revision is null and effective_execution_digest is null)
    or (runner_revision <> 'recorded-fixture-v1' and fixture_key is null and fixture_revision_id is null
      and inference_connection_revision is not null and effective_execution_digest is not null)
  ),
  drop constraint factory_benchmark_trials_failure_code_check,
  add constraint factory_benchmark_trials_failure_code_check check (
    failure_code in (
      'sandbox_unavailable', 'replay_unavailable', 'fixture_unavailable', 'candidate_failed', 'validation_failed',
      'checkpoint_unavailable', 'attempt_lost', 'deadline_elapsed'
    ) or (runner_revision <> 'recorded-fixture-v1' and failure_code in (
      'cli_pin_mismatch', 'sandbox_binding_unavailable', 'replay_prompt_unavailable', 'inference_relay_unavailable',
      'provider_receipt_unavailable'
    ))
  );

alter table public.factory_benchmark_schedules
  drop constraint factory_benchmark_schedule_runner_check,
  add constraint factory_benchmark_schedule_runner_check check (
    (runner_revision = 'recorded-fixture-v1' and inference_connection_revision is null)
    or (runner_revision <> 'recorded-fixture-v1' and inference_connection_revision is not null
      and task_fixtures = '{}'::jsonb)
  );

-- Each definition below is the live one with only its provider literal sites
-- replaced by a registry lookup. Signatures, volatility, security and grants
-- are unchanged.

CREATE OR REPLACE FUNCTION internal.factory_benchmark_node_axis_profiles(p_workspace_id uuid, p_factory_id uuid, p_suite_revision_id uuid, p_definition_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(id uuid, definition_id uuid, definition_digest text, model_key text, harness text, harness_model text, worker_runtime text, sandbox_provider text, sandbox_connection_revision uuid, toolchain text, toolchain_digest text, unavailable_reason text)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with suite_repositories as (
    select distinct inputs.repository_id
    from public.factory_benchmark_suite_members member
    join public.factory_benchmark_task_revisions task on (task.workspace_id, task.factory_id, task.task_id, task.id) =
      (member.workspace_id, member.factory_id, member.task_id, member.task_revision_id)
    join public.factory_benchmark_task_inputs inputs on (inputs.workspace_id, inputs.factory_id, inputs.task_id) =
      (member.workspace_id, member.factory_id, member.task_id)
    where (member.workspace_id, member.factory_id, member.suite_revision_id) =
      (p_workspace_id, p_factory_id, p_suite_revision_id)
      and task.replay_eligibility = 'eligible' and inputs.repository_id is not null
  ), revisions as (
    select revision.id, revision.canonical_digest, revision.schema_version, revision.definition_json::jsonb as definition
    from public.factory_definition_revisions revision
    where (revision.workspace_id, revision.factory_id) = (p_workspace_id, p_factory_id)
      and (p_definition_ids is null or revision.id = any(p_definition_ids))
  ), latest as (
    select distinct on (revision.id, probe.agent_provider, probe.agent_model)
      probe.id, revision.id as definition_id, revision.canonical_digest, revision.schema_version,
      revision.definition, repository.id as repository_id, probe.agent_provider, probe.agent_model, probe.capabilities, probe.status,
      probe.sandbox_connection_revision
    from revisions revision
    join public.github_repositories repository
      on (repository.workspace_id, repository.factory_id, repository.id::text) =
        (p_workspace_id, p_factory_id, revision.definition->>'repositoryId')
      and not repository.is_archived
    join public.sandbox_capability_checks probe
      on (probe.workspace_id, probe.github_repository_id, probe.sandbox_provider) =
        (p_workspace_id, repository.id, 'vercel')
      and (probe.factory_definition_digest is null or probe.factory_definition_digest = revision.canonical_digest)
    join public.workspace_vercel_sandbox_connections connection
      on (connection.workspace_id, connection.connection_revision, connection.status) =
        (p_workspace_id, probe.sandbox_connection_revision, 'connected')
    where revision.definition->>'sandboxProvider' = 'vercel'
      and probe.agent_provider in ('codex', 'opencode')
      and internal.benchmark_inference_harness_model_key(probe.agent_provider, probe.agent_model) is not null
    order by revision.id, probe.agent_provider, probe.agent_model,
      (probe.factory_definition_digest is not null) desc, probe.checked_at desc, probe.id desc
  ), toolchains as (
    select latest.*, substring(btrim(split_part(capabilities#>>'{agentCli,detail}', E'\n', -1)) from
      '^(?:codex(?:-cli)?[[:space:]]+|opencode[[:space:]]+)?([0-9]+\.[0-9]+\.[0-9]+(?:[-+][a-zA-Z0-9.-]+)?)$') as cli_version
    from latest
  )
  select latest.id, latest.definition_id, canonical_digest,
    internal.benchmark_inference_harness_model_key(agent_provider, agent_model),
    agent_provider, agent_model, 'node'::text, 'vercel'::text, latest.sandbox_connection_revision,
    concat_ws(' ', case when agent_provider = 'codex' then 'Codex' else 'OpenCode' end, cli_version),
    encode(sha256(convert_to(capabilities::text, 'UTF8')), 'hex'),
    case
      when internal.factory_definition_has_stage_agent_override(definition)
        then 'This definition overrides the runtime for a stage. Comparisons need one runtime.'
      when status <> 'success' or exists (
        select 1 from unnest(array['agentCli','git','node','packageManager','playwrightPackage','chromium','screenshotSmoke']
          || case when agent_provider = 'codex' then array['codexExternalSandbox'] else '{}'::text[] end) required(key)
        where capabilities->required.key->'ok' is distinct from 'true'::jsonb
      ) then 'Run a successful capability check for this model, harness, and connection.'
      when cli_version is null
        then 'The capability check did not record the CLI version.'
      when exists (select 1 from suite_repositories where suite_repositories.repository_id <> latest.repository_id)
        then 'An eligible task was captured from a different repository than this factory revision.'
      when latest.schema_version not in (1, 2)
        or definition->>'schemaVersion' is distinct from latest.schema_version::text
        or definition->>'kind' is distinct from 'serial'
        then 'This comparison requires an exact compiled factory definition.'
      when not exists (
        select 1 from public.pipelines pipeline
        where (pipeline.workspace_id, pipeline.factory_id, pipeline.id::text) =
          (p_workspace_id, p_factory_id, definition->>'pipelineId')
      ) then 'The pipeline in this definition is unavailable.'
      when case
        when not definition ? 'skillIds' then false
        when jsonb_typeof(definition->'skillIds') is distinct from 'array' then true
        else jsonb_array_length(definition->'skillIds') > 20
          or jsonb_array_length(definition->'skillIds') <> (
            select count(*) from public.factory_skill_revisions skill
            where (skill.workspace_id, skill.factory_id) = (p_workspace_id, p_factory_id) and skill.revoked_at is null
              and skill.id::text in (select jsonb_array_elements_text(definition->'skillIds'))
          )
      end then 'A selected skill revision is missing, revoked, or unavailable in this factory.'
      when jsonb_array_length(coalesce(definition#>'{mcpManifest,servers}', '[]'::jsonb)) > 0
        then 'This definition declares remote tools. This comparison profile supports local tools.'
      when jsonb_typeof(definition->'stages') is distinct from 'array' or definition->'stages' = '[]'::jsonb
        then 'This definition does not have any stages.'
      when exists (
        select 1 from jsonb_array_elements(definition->'stages') stage
        where not exists (
          select 1 from public.pipeline_stages active
          where active.workspace_id = p_workspace_id and active.pipeline_id::text = definition->>'pipelineId'
            and active.id::text = stage->>'id' and active.archived_at is null
        )
      ) then 'A stage in this definition is unavailable.'
    end
  from toolchains latest
$function$;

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
$function$;

CREATE OR REPLACE FUNCTION internal.admit_factory_benchmark_live_trial(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_trial_id uuid, p_task_revision_id uuid, p_policy_revision_id uuid, p_policy_digest text, p_candidate_key text, p_sandbox_connection_revision uuid, p_inference_connection_revision uuid)
 RETURNS public.factory_benchmark_trials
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
    and connection.revoked_at is null for share of connection,sandbox;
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
    (p_workspace_id,p_factory_id,p_inference_connection_revision) and connection.revoked_at is null;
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

CREATE OR REPLACE FUNCTION public.reconcile_factory_benchmark_schedules(p_limit integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '100ms'
AS $function$
declare
  schedule public.factory_benchmark_schedules;
  scoped record;
  cell record;
  execution public.factory_benchmark_trials;
  snapshot jsonb;
  issue text;
  admitted integer := 0;
begin
  perform internal.assert_checkpoint_publication_service();
  if not coalesce(p_limit between 1 and 100, false) then
    raise exception 'Invalid benchmark scheduling batch size.' using errcode = '22023';
  end if;
  -- Node and workerd use the same bounded maintenance pass. Sorting by last
  -- attempt lets a blocked or budget-exhausted schedule yield to other factories.
  if not pg_try_advisory_xact_lock(hashtextextended('wallie/benchmark-schedule-reconcile/v1', 0)) then return 0; end if;
  for scoped in
    select control.workspace_id, control.factory_id, control.experiment_id, control.actor_user_id,
      frozen.policy_revision_id, frozen.policy_digest, frozen.eligible_trial_count
    from public.factory_benchmark_schedules control
    join public.factory_benchmark_experiments frozen on (frozen.workspace_id, frozen.factory_id, frozen.id) =
      (control.workspace_id, control.factory_id, control.experiment_id)
    where (
      control.state = 'active' and frozen.eligible_trial_count > 0 and (select count(*)
        from public.factory_benchmark_schedule_trials scheduled where
        (scheduled.workspace_id, scheduled.factory_id, scheduled.experiment_id) =
        (control.workspace_id, control.factory_id, control.experiment_id)) <
        least(control.max_admitted_trials, frozen.eligible_trial_count)
    ) or exists (
      select 1 from public.factory_benchmark_schedule_trials scheduled
      where (scheduled.workspace_id, scheduled.factory_id, scheduled.experiment_id) =
        (control.workspace_id, control.factory_id, control.experiment_id)
        and (scheduled.accounted_at is null or exists (select 1 from public.factory_benchmark_schedule_evaluations scoring
          where scoring.trial_id = scheduled.trial_id and scoring.accounted_at is null))
    )
    order by control.last_reconciled_at asc nulls first, control.created_at, control.experiment_id
    limit p_limit
  loop
    begin
      -- Lock factory authority before the schedule, matching configure and control.
      issue := null;
      begin
        perform internal.assert_factory_manager(scoped.workspace_id, scoped.factory_id, scoped.actor_user_id);
      exception when insufficient_privilege or no_data_found then
        issue := 'pinned-input-unavailable';
      end;
      select * into schedule from public.factory_benchmark_schedules control
      where (control.workspace_id, control.factory_id, control.experiment_id) =
        (scoped.workspace_id, scoped.factory_id, scoped.experiment_id) for update;
      if not found then continue; end if;

      perform internal.refresh_factory_benchmark_schedule_costs(schedule);
      snapshot := internal.factory_benchmark_schedule_snapshot(schedule);
      if schedule.state = 'active' and issue is null and schedule.actor_user_id = scoped.actor_user_id
        and (snapshot->>'admittedTrialCount')::integer < least(schedule.max_admitted_trials, scoped.eligible_trial_count)
        and (snapshot->>'queuedTrialCount')::integer + (snapshot->>'runningTrialCount')::integer < schedule.factory_concurrency_limit
        and schedule.execution_reserve_usd <= internal.factory_benchmark_schedule_available_usd(snapshot)
      then
        select frozen.trial_id, frozen.task_revision_id, frozen.candidate_key into strict cell
        from public.factory_benchmark_experiment_trials frozen
        where (frozen.workspace_id, frozen.factory_id, frozen.experiment_id) =
          (scoped.workspace_id, scoped.factory_id, scoped.experiment_id)
          and frozen.replay_eligibility = 'eligible'
          and not exists (select 1 from public.factory_benchmark_schedule_trials known where known.trial_id = frozen.trial_id)
        order by frozen.repetition, frozen.candidate_key, frozen.task_revision_id
        limit 1;

        begin
          perform pg_advisory_xact_lock(hashtextextended(cell.trial_id::text, 616));
          if exists (select 1 from public.factory_benchmark_trials existing where existing.id = cell.trial_id) then
            raise exception 'Frozen trial identity is already in use.' using errcode = '23505';
          end if;
          if internal.is_live_benchmark_runner(schedule.runner_revision) then
            execution := internal.admit_factory_benchmark_live_trial(scoped.workspace_id,scoped.factory_id,schedule.actor_user_id,
              cell.trial_id,cell.task_revision_id,scoped.policy_revision_id,scoped.policy_digest,cell.candidate_key,
              schedule.sandbox_connection_revision,schedule.inference_connection_revision);
          else
            execution := internal.admit_factory_benchmark_trial(scoped.workspace_id, scoped.factory_id, schedule.actor_user_id,
              cell.trial_id, cell.task_revision_id, scoped.policy_revision_id, scoped.policy_digest,
              schedule.task_fixtures->>cell.task_revision_id::text, schedule.sandbox_connection_revision);
          end if;
          insert into public.factory_benchmark_schedule_trials(trial_id, workspace_id, factory_id, experiment_id, run_id, reserve_usd)
          values (cell.trial_id, scoped.workspace_id, scoped.factory_id, scoped.experiment_id, execution.run_id, schedule.execution_reserve_usd);
          admitted := admitted + 1;
        exception
          when insufficient_privilege or no_data_found or sqlstate 'PT422' or sqlstate 'PT409' or sqlstate 'P0011' then
            issue := 'pinned-input-unavailable';
          when unique_violation then issue := 'trial-identity-conflict';
        end;
      end if;
      update public.factory_benchmark_schedules control
      set last_reconciled_at = clock_timestamp(), admission_issue = case when schedule.state = 'active' then issue end
      where (control.workspace_id, control.factory_id, control.experiment_id) =
        (scoped.workspace_id, scoped.factory_id, scoped.experiment_id);
    exception when lock_not_available then
      -- Yield contended scopes without rolling back progress in other factories.
      continue;
    end;
  end loop;
  return admitted;
end;
$function$;

CREATE OR REPLACE FUNCTION public.claim_next_agent_job(accept_benchmark_trials boolean, default_concurrency_limit integer, p_worker_runtime text)
 RETURNS SETOF public.agent_jobs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  candidate public.agent_jobs%rowtype;
  configured_limit int;
  factory_limit int;
  scheduled_trial public.factory_benchmark_schedule_trials;
  effective_limit int;
  running_count int;
  selected_provider text;
  release_state internal.git_continuity_release_control%rowtype;
  pipeline_job boolean;
  session_owner public.sessions;
  definition jsonb;
  workflow_root_id uuid;
  budget_root_id uuid;
  budget_execution internal.factory_workflow_executions;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_worker_runtime not in ('node','workerd') or p_worker_runtime is null then
    raise exception 'A supported worker runtime is required.' using errcode = '22023';
  end if;
  select * into strict release_state from internal.git_continuity_release_control where singleton for share;
  delete from public.workspace_sandbox_connection_mutations where expires_at <= now();

  for candidate in
    select ready.* from public.agent_jobs ready
    join public.sessions owner on (owner.workspace_id, owner.id) = (ready.workspace_id, ready.session_id)
    where ready.status = 'queued' and (ready.scheduled_at is null or ready.scheduled_at <= now())
      and (
        (owner.execution_purpose = 'production'
          and (not owner.execute_pinned_definition or coalesce(internal.effective_factory_routing_execution(
            owner.workspace_id, owner.factory_id, owner.id)#>>'{configuration,workerRuntime}', p_worker_runtime) = p_worker_runtime)
          and (owner.pipeline_id is null or (release_state.enabled
          and exists (select 1 from public.session_git_continuity_enrollments enrolled
            where (enrolled.workspace_id, enrolled.session_id) = (owner.workspace_id, owner.id)))))
        or (accept_benchmark_trials is true and owner.execution_purpose = 'benchmark'
          and ready.attempt_count = 0 and exists (select 1 from public.factory_benchmark_trials trial
            where (trial.workspace_id, trial.session_id, trial.job_id, trial.status) =
              (owner.workspace_id, owner.id, ready.id, 'queued')
              and (trial.runner_revision = 'recorded-fixture-v1' or
                (internal.is_live_benchmark_runner(trial.runner_revision) and p_worker_runtime = 'workerd'))))
      )
    order by (owner.execution_purpose = 'benchmark'), ready.created_at, ready.id
  loop
    perform 1 from public.workspaces where id=candidate.workspace_id and deletion_requested_at is null for share skip locked;
    if not found then continue; end if;
    select * into session_owner from public.sessions
      where (workspace_id, id) = (candidate.workspace_id, candidate.session_id);
    if not found then continue; end if;
    pipeline_job := session_owner.execution_purpose = 'production' and session_owner.pipeline_id is not null;

    -- A pause or cancel owns the schedule before changing any job. Standalone
    -- fixture trials, which have no experiment reservation, keep their old path.
    if session_owner.execution_purpose = 'benchmark' then
      select scheduled.* into scheduled_trial from public.factory_benchmark_schedule_trials scheduled
      join public.factory_benchmark_trials trial on trial.id = scheduled.trial_id
      where trial.job_id = candidate.id;
      if found then
        perform 1 from public.factory_benchmark_schedules schedule
        where (schedule.workspace_id, schedule.factory_id, schedule.experiment_id) =
          (scheduled_trial.workspace_id, scheduled_trial.factory_id, scheduled_trial.experiment_id)
          and schedule.state = 'active' for share skip locked;
        if not found then continue; end if;
      end if;
    end if;

    workflow_root_id := internal.find_factory_workflow_lifecycle_root(session_owner.id);
    budget_root_id := null;
    if workflow_root_id is not null then
      perform 1 from public.factories factory
      where (factory.workspace_id, factory.id, factory.status) =
        (candidate.workspace_id, session_owner.factory_id, 'active')
      for share skip locked;
      if not found then continue; end if;
      perform 1 from public.sessions root
      where (root.id, root.workspace_id, root.factory_id) =
        (workflow_root_id, candidate.workspace_id, session_owner.factory_id)
        and (root.archived_at is null or root.phase_status = 'approved')
        and (root.id = candidate.session_id or root.phase_status <> 'rejected')
      for no key update skip locked;
      if not found then continue; end if;
      select workflow.* into budget_execution from internal.factory_workflow_executions workflow
      where workflow.root_session_id = workflow_root_id for no key update skip locked;
      if not found or budget_execution.lifecycle_status <> 'running' then continue; end if;
      if budget_execution.workflow_json::jsonb ? 'delegationPolicy' then budget_root_id := workflow_root_id; end if;
    end if;

    select * into candidate from public.agent_jobs where id = candidate.id and status = 'queued'
      and (scheduled_at is null or scheduled_at <= now()) for update skip locked;
    if not found then continue; end if;
    if not pg_try_advisory_xact_lock(hashtextextended(candidate.workspace_id::text, 0)) then continue; end if;

    definition := internal.pinned_session_execution_definition(session_owner);
    if definition is not null then
      selected_provider := definition->>'sandboxProvider';
      configured_limit := (definition #>> '{agent,concurrencyLimit}')::integer;
    else
      select active_provider into selected_provider
      from public.workspace_sandbox_settings where workspace_id = candidate.workspace_id;
      selected_provider := coalesce(selected_provider, 'vercel');

      select value_json::integer into configured_limit
      from public.workspace_agent_config
      where workspace_id = candidate.workspace_id
        and key = 'concurrency_limit'
        and jsonb_typeof(value_json) = 'number';
    end if;

    if session_owner.execution_purpose = 'benchmark' then selected_provider := 'vercel'; end if;
    if exists (
      select 1 from public.workspace_sandbox_connection_mutations
      where workspace_id = candidate.workspace_id
        and provider = selected_provider
        and expires_at > now()
    ) then continue; end if;

    effective_limit := coalesce(configured_limit, default_concurrency_limit);
    select count(*) into running_count from public.agent_jobs
    where workspace_id = candidate.workspace_id and status in ('started', 'running');
    if running_count >= effective_limit then continue; end if;
    if session_owner.execution_purpose = 'benchmark' then
      if effective_limit > 1 and running_count >= effective_limit - 1 then continue; end if;

      -- A pinned production job can have a smaller limit than today's
      -- workspace default. Drain existing benchmark claims for that workspace.
      if exists (
        select 1 from public.agent_jobs waiting
        join public.sessions owner on (owner.workspace_id, owner.id) = (waiting.workspace_id, waiting.session_id)
        where waiting.workspace_id = candidate.workspace_id and waiting.status = 'queued'
          and (waiting.scheduled_at is null or waiting.scheduled_at <= now())
          and owner.execution_purpose = 'production'
          and not exists (
            select 1 from internal.factory_workflow_executions parked
            where parked.root_session_id = internal.find_factory_workflow_lifecycle_root(owner.id)
              and parked.lifecycle_status <> 'running'
          )
          and (owner.pipeline_id is null or (release_state.enabled
            and exists (select 1 from public.session_git_continuity_enrollments enrolled
              where (enrolled.workspace_id, enrolled.session_id) = (owner.workspace_id, owner.id))))
      ) then continue; end if;

      select min(schedule.factory_concurrency_limit) into factory_limit
      from public.factory_benchmark_schedules schedule
      where (schedule.workspace_id, schedule.factory_id) = (candidate.workspace_id, session_owner.factory_id)
        and schedule.state = 'active'
        and exists (
          select 1 from public.factory_benchmark_schedule_trials scheduled
          join public.factory_benchmark_trials outstanding
            on (outstanding.id, outstanding.run_id) = (scheduled.trial_id, scheduled.run_id)
          where (scheduled.workspace_id, scheduled.factory_id, scheduled.experiment_id) =
            (schedule.workspace_id, schedule.factory_id, schedule.experiment_id)
            and outstanding.status in ('queued', 'running')
        );
      if factory_limit is not null and (select count(*)
        from public.factory_benchmark_trials trial join public.agent_jobs running on running.id = trial.job_id
        where (trial.workspace_id, trial.factory_id) = (candidate.workspace_id, session_owner.factory_id)
          and running.status in ('started', 'running')) >= factory_limit
      then continue; end if;
    end if;

    if budget_root_id is not null and not internal.reserve_factory_workflow_attempt(
      budget_execution, session_owner.id, candidate.id, candidate.attempt_count + 1
    ) then continue; end if;

    return query
    update public.agent_jobs
    set status = 'running', attempt_count = attempt_count + 1, last_error = null,
        started_at = now(), scheduled_at = null, claimed_worker_runtime = p_worker_runtime,
        git_continuity_release_revision=case when pipeline_job then release_state.revision else null end
    where id = candidate.id and status = 'queued'
    returning *;
    return;
  end loop;
  return;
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
  where key.id = trial.inference_connection_revision and key.revoked_at is null;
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
  if trial.id is null or (trial.runner_revision,trial.run_id,trial.attempt_count,trial.status)
    is distinct from (internal.qualified_benchmark_runner_revision(),p_run_id,p_attempt_count,'running')
    or trial.deadline_at <= clock_timestamp()
    or not exists (select 1 from public.agent_jobs job where job.id = p_job_id
      and job.attempt_count = p_attempt_count and job.status in ('started','running'))
    or not exists (select 1 from public.agent_runs run where run.id = p_run_id
      and run.attempt_count = p_attempt_count and run.status = 'running')
  then return null; end if;
  return trial;
end;
$function$;

CREATE OR REPLACE FUNCTION public.finish_factory_benchmark_inference_request(p_request_id uuid, p_status text, p_observed_model text DEFAULT NULL::text, p_input_tokens integer DEFAULT NULL::integer, p_output_tokens integer DEFAULT NULL::integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  trial public.factory_benchmark_trials;
  delivery_allowed boolean := false;
  resolved_status text := p_status;
  aggregate internal.factory_benchmark_inference_receipts;
begin
  perform internal.assert_checkpoint_publication_service();
  if not coalesce(p_status in ('completed','failed','unavailable'),false)
    or (p_input_tokens is null) <> (p_output_tokens is null)
    or coalesce(least(p_input_tokens,p_output_tokens) < 0,false)
    or coalesce(length(p_observed_model) > 200,false) then return false; end if;
  select current.* into trial from internal.factory_benchmark_inference_requests request
  join public.factory_benchmark_trials current on current.id = request.trial_id
  where request.id = p_request_id and (p_observed_model is null or request.expected_model = p_observed_model)
    and (p_status <> 'completed' or p_observed_model is not null);
  if not found then return false; end if;

  -- Match the trial close and adoption lock order before touching requests,
  -- so a late usage update cannot race aggregate creation or adoption.
  trial := internal.lock_factory_benchmark_trial(trial.id,trial.job_id);
  if trial.id is null or not internal.is_live_benchmark_runner(trial.runner_revision) then return false; end if;
  if p_status = 'completed' then
    if (internal.lock_live_factory_benchmark_trial(trial.id,trial.job_id,trial.run_id,trial.attempt_count)).id is not null then
      perform 1 from internal.factory_benchmark_inference_connections connection
      join internal.factory_benchmark_live_sandbox_bindings binding on binding.trial_id = trial.id
      join public.workspace_vercel_sandbox_connections sandbox
        on (sandbox.workspace_id,sandbox.connection_revision,sandbox.status) =
          (connection.workspace_id,connection.sandbox_connection_revision,'connected')
      where connection.id = trial.inference_connection_revision and connection.revoked_at is null
        and binding.ready_at is not null and binding.closed_at is null
        and not exists (select 1 from internal.factory_benchmark_replay_revocations revocation
          where revocation.policy_revision_id = trial.policy_revision_id)
      for share of connection;
      delivery_allowed := found;
    end if;
    -- A canceled call can still have measured usage. Keep its receipt without
    -- authorizing delivery of a completed provider response to the sandbox.
    if not delivery_allowed then resolved_status := 'unavailable'; end if;
  end if;
  update internal.factory_benchmark_inference_requests request
  set status = resolved_status, observed_model = p_observed_model, input_tokens = p_input_tokens,
    output_tokens = p_output_tokens, finished_at = clock_timestamp()
  where request.id = p_request_id and request.trial_id = trial.id and request.status = 'started';
  if found then return p_status <> 'completed' or delivery_allowed; end if;
  -- Closing a request forbids delivery. An exact late observation may fill
  -- the missing token pair once while leaving status and finish time intact.
  if p_input_tokens is not null then
    update internal.factory_benchmark_inference_requests request
    set observed_model = coalesce(request.observed_model,p_observed_model), input_tokens = p_input_tokens,
      output_tokens = p_output_tokens
    where request.id = p_request_id and request.trial_id = trial.id and request.status = 'unavailable'
      and request.input_tokens is null and request.output_tokens is null
      and (request.observed_model is null or p_observed_model is null or request.observed_model = p_observed_model);
    if found then
      update internal.factory_benchmark_inference_receipts receipt
      set unavailable_usage_count = receipt.unavailable_usage_count - 1,
        input_tokens = receipt.input_tokens + p_input_tokens,
        output_tokens = receipt.output_tokens + p_output_tokens
      where receipt.trial_id = trial.id and receipt.unavailable_usage_count > 0
      returning * into aggregate;
      if aggregate.id is not null and aggregate.unavailable_usage_count = 0 then
        update public.agent_runs run
        set input_tokens = aggregate.input_tokens, output_tokens = aggregate.output_tokens,
          token_provenance = 'measured', usage_unavailable_reason = null
        where (run.workspace_id,run.session_id,run.id,run.attempt_count,run.status,run.token_provenance) =
          (trial.workspace_id,trial.session_id,trial.run_id,trial.attempt_count,'success','unavailable')
          and exists (select 1 from public.factory_benchmark_trial_results result
            where (result.trial_id,result.run_id,result.inference_receipt_id) = (trial.id,run.id,aggregate.id));
      end if;
      return p_status <> 'completed';
    end if;
  end if;
  return (p_status <> 'completed' or delivery_allowed) and exists (select 1 from internal.factory_benchmark_inference_requests request
    where request.id = p_request_id and request.trial_id = trial.id and (
      (request.status,request.observed_model,request.input_tokens,request.output_tokens) is not distinct from
        (resolved_status,p_observed_model,p_input_tokens,p_output_tokens)
      or (p_status <> 'completed' and request.status = 'unavailable' and p_input_tokens is not null
        and (request.input_tokens,request.output_tokens) = (p_input_tokens,p_output_tokens)
        and (p_observed_model is null or request.observed_model = p_observed_model))
    ));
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
  where (current.id,current.job_id,current.run_id,current.attempt_count,current.runner_revision) =
    (p_trial_id,p_job_id,p_run_id,p_attempt_count,internal.qualified_benchmark_runner_revision());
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

CREATE OR REPLACE FUNCTION public.fail_factory_benchmark_trial(p_trial_id uuid, p_job_id uuid, p_attempt_count integer, p_run_id uuid, p_failure_code text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  trial public.factory_benchmark_trials;
  qualified_failures constant text[] := array['cli_pin_mismatch','sandbox_binding_unavailable','replay_prompt_unavailable',
    'inference_relay_unavailable','provider_receipt_unavailable'];
begin
  perform internal.assert_checkpoint_publication_service();
  if p_failure_code is null or (p_failure_code not in (
    'sandbox_unavailable','replay_unavailable','fixture_unavailable','candidate_failed',
    'validation_failed','checkpoint_unavailable','attempt_lost'
  ) and p_failure_code <> all(qualified_failures)) then
    raise exception 'Unknown trial failure code.' using errcode = '22023';
  end if;
  trial := internal.lock_factory_benchmark_trial(p_trial_id, p_job_id);
  if trial.id is null or (trial.attempt_count, trial.run_id) is distinct from (p_attempt_count, p_run_id) then
    return false;
  end if;
  if p_failure_code = any(qualified_failures) and not internal.is_live_benchmark_runner(trial.runner_revision) then
    raise exception 'Unknown trial failure code.' using errcode = '22023';
  end if;
  if trial.status = 'error' then return trial.failure_code = p_failure_code; end if;
  if trial.status <> 'running' or public.fail_session_job_attempt(
    p_job_id, p_attempt_count, 'Benchmark trial failed.', false, 0, p_run_id
  ) <> 'error' then return false; end if;
  update public.factory_benchmark_trials set failure_code = p_failure_code
  where id = p_trial_id and status = 'error';
  return found;
end;
$function$;

CREATE OR REPLACE FUNCTION internal.capture_failed_factory_benchmark_usage()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  receipt internal.factory_benchmark_inference_receipts;
begin
  select usage.* into receipt
  from public.factory_benchmark_trials trial
  join internal.factory_benchmark_inference_receipts usage on usage.trial_id = trial.id
  where (trial.workspace_id,trial.session_id,trial.job_id,trial.run_id,trial.attempt_count) =
    (new.workspace_id,new.session_id,new.agent_job_id,new.id,new.attempt_count)
    and internal.is_live_benchmark_runner(trial.runner_revision) and trial.status in ('running','error')
    and usage.unavailable_usage_count = 0;
  if found then
    new.input_tokens := receipt.input_tokens;
    new.output_tokens := receipt.output_tokens;
    new.token_provenance := 'measured';
    new.usage_recorded_at := clock_timestamp();
    new.usage_unavailable_reason := case when new.cost_provenance = 'unavailable' then 'provider_did_not_report' end;
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION internal.capture_late_failed_factory_benchmark_usage()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  update public.agent_runs run
  set input_tokens = new.input_tokens, output_tokens = new.output_tokens,
    token_provenance = 'measured', usage_recorded_at = clock_timestamp(),
    usage_unavailable_reason = case when run.cost_provenance = 'unavailable' then 'provider_did_not_report' end
  from public.factory_benchmark_trials trial
  where trial.id = new.trial_id and internal.is_live_benchmark_runner(trial.runner_revision) and trial.status = 'error'
    and (run.workspace_id,run.session_id,run.agent_job_id,run.id,run.attempt_count) =
      (trial.workspace_id,trial.session_id,trial.job_id,trial.run_id,trial.attempt_count)
    and run.status = 'error' and run.started_at is not null and run.token_provenance = 'unavailable';
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION internal.factory_benchmark_frontier_trial_facts(p_workspace_id uuid, p_factory_id uuid, p_experiment_id uuid, p_scorer_revision_id uuid, p_candidate_key text)
 RETURNS TABLE(trial_id uuid, task_revision_id uuid, candidate_key text, repetition integer, seed integer, timeout_ms integer, eligibility text, disposition text, started boolean, comparable boolean, verdict text, judge_signature text, known_nonpass boolean, open_work boolean, measured_usd numeric, estimated_usd numeric, cost_state text, priced_usd numeric, cost_usd numeric, price_revision_id uuid)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with judge_admission as materialized (
    select scorer.definition
    from public.factory_benchmark_schedules schedule
    join public.factory_benchmark_evaluation_plans plan using (workspace_id,factory_id,experiment_id)
    join public.factories factory on (factory.workspace_id,factory.id) = (schedule.workspace_id,schedule.factory_id)
    join public.factory_scorer_revisions scorer on (scorer.workspace_id,scorer.factory_id,scorer.id) =
      (schedule.workspace_id,schedule.factory_id,p_scorer_revision_id)
    where (schedule.workspace_id,schedule.factory_id,schedule.experiment_id) = (p_workspace_id,p_factory_id,p_experiment_id)
      and factory.status = 'active' and schedule.state in ('active','paused')
      and internal.factory_benchmark_evaluation_budget_block(schedule,plan.budget_limit_usd)
        is distinct from 'evaluation_budget_exhausted'
  ), cells as materialized (
    select fact.*,trial.attempt_count,trial.session_id,candidate.price_revision_id,
      -- A pinned price turns measured tokens into priced execution cost only
      -- where the exact execution has no measured or estimated dollars.
      case when fact.execution_provenance = 'unavailable' and usage.token_provenance = 'measured' then
        internal.benchmark_model_priced_cost_usd(price,usage.input_tokens,null::bigint,usage.output_tokens) end
        as priced_execution_usd,
      coalesce(internal.is_live_benchmark_runner(trial.runner_revision) and fact.started and trial.attempt_count is not null
        and (trial.effective_execution_digest,trial.inference_connection_revision) =
          (candidate.candidate_key,candidate.live_inference_connection_revision)
        and candidate.worker_runtime = 'workerd' and internal.benchmark_inference_provider_for_model_key(candidate.canonical_model_key)
          = internal.benchmark_inference_provider_for_runner(trial.runner_revision)
        and case fact.disposition
          when 'succeeded' then fact.actual_runtime = 'workerd' and inference.id = result.inference_receipt_id
            and inference.observed_model = split_part(candidate.canonical_model_key,'/',2)
          when 'failed' then coalesce(inference.observed_model = split_part(candidate.canonical_model_key,'/',2),false)
            or observed.model_matched
          when 'timed_out' then coalesce(inference.observed_model = split_part(candidate.canonical_model_key,'/',2),false)
            or observed.model_matched
          else false end,false) as comparable
    from internal.factory_benchmark_comparison_trial_facts(p_workspace_id,p_factory_id,p_experiment_id,statement_timestamp(),p_candidate_key) fact
    join public.factory_benchmark_experiment_candidates candidate
      on (candidate.workspace_id,candidate.factory_id,candidate.experiment_id,candidate.candidate_key) =
        (p_workspace_id,p_factory_id,p_experiment_id,fact.candidate_key)
    left join public.factory_benchmark_trials trial on (trial.workspace_id,trial.factory_id,trial.id,trial.run_id) =
      (p_workspace_id,p_factory_id,fact.trial_id,fact.run_id)
    left join public.factory_benchmark_trial_results result on (result.workspace_id,result.factory_id,result.trial_id,result.run_id,
        result.result_digest) = (p_workspace_id,p_factory_id,fact.trial_id,fact.run_id,fact.result_digest)
    left join internal.factory_benchmark_inference_receipts inference on inference.trial_id = trial.id
    left join public.agent_runs usage on (usage.workspace_id,usage.session_id,usage.id) =
      (p_workspace_id,trial.session_id,fact.run_id) and fact.started
    left join public.benchmark_model_price_revisions price on (price.workspace_id,price.id) =
      (candidate.workspace_id,candidate.price_revision_id)
    cross join lateral (
      select fact.disposition in ('failed','timed_out') and exists (
        select 1 from internal.factory_benchmark_inference_requests request
        where request.trial_id = trial.id and request.status <> 'started'
          and (request.expected_model,request.observed_model) =
            (split_part(candidate.canonical_model_key,'/',2),split_part(candidate.canonical_model_key,'/',2))
      ) as model_matched
    ) observed
  ), selected_jobs as materialized (
    select cell.trial_id,cell.run_id,sample.id as sample_id,sample.target_commit_sha,job.id as job_id,job.status as job_status
    from cells cell join public.factory_scorer_sample_receipts sample
      on (sample.workspace_id,sample.factory_id,sample.benchmark_trial_id,sample.session_id,sample.run_id,
          sample.benchmark_result_digest,sample.target_commit_sha,sample.scorer_revision_id) =
        (p_workspace_id,p_factory_id,cell.trial_id,cell.session_id,cell.run_id,
          cell.result_digest,cell.evaluation_commit_sha,p_scorer_revision_id)
    join public.factory_evaluation_jobs job on (job.workspace_id,job.factory_id,job.session_id,job.run_id,
        job.sample_receipt_id,job.scorer_revision_id,job.target_commit_sha) =
      (sample.workspace_id,sample.factory_id,sample.session_id,sample.run_id,
        sample.id,sample.scorer_revision_id,sample.target_commit_sha) and job.source_attempt_id is null
  ), attempts as materialized (
    select selected.trial_id,selected.job_status,
      row_number() over (partition by selected.job_id order by attempt.attempt_number desc) as newest,
      case when selected.job_status = 'succeeded' and attempt.outcome = 'succeeded' and invocation.status = 'completed'
        and settled.status in ('pass','fail') and settled.evidence_digest = invocation.evidence_digest
        and settled.profile_revision_id = invocation.profile_revision_id then settled.status end as verdict,
      case when settled.profile_revision_id is not null and nullif(btrim(settled.provider_model),'') is not null
        and nullif(btrim(settled.provider_name),'') is not null and settled.adapter_runtime is not null
        then jsonb_build_array(settled.profile_revision_id,settled.adapter_runtime,settled.provider_model,settled.provider_name)::text end as signature,
      case when reservation.accounted_at is not null then reservation.cost_provenance
        when settled.attempt_id is not null then case when settled.started_at is null then 'never_started' else settled.cost_provenance end
        when attempt.settled_at is null then 'pending'
        when invocation.started_at is not null then 'unavailable'
        else 'never_started' end as provenance,
      coalesce(reservation.actual_usd,settled.cost_usd) as observed_usd
    from selected_jobs selected join public.factory_evaluation_attempts attempt
      on (attempt.workspace_id,attempt.factory_id,attempt.job_id) = (p_workspace_id,p_factory_id,selected.job_id)
    left join public.factory_evaluation_receipts settled on (settled.workspace_id,settled.factory_id,settled.job_id,
        settled.attempt_id,settled.run_id,settled.scorer_revision_id,settled.sample_receipt_id,settled.target_commit_sha) =
      (p_workspace_id,p_factory_id,selected.job_id,attempt.id,selected.run_id,p_scorer_revision_id,selected.sample_id,selected.target_commit_sha)
    left join public.factory_judge_invocations invocation on (invocation.workspace_id,invocation.factory_id,invocation.job_id,invocation.attempt_id) =
      (p_workspace_id,p_factory_id,selected.job_id,attempt.id)
    left join public.factory_benchmark_schedule_evaluations reservation on (reservation.trial_id,reservation.attempt_id) =
      (selected.trial_id,attempt.id)
  ), judge as (
    select attempt.trial_id,max(attempt.verdict) filter (where attempt.newest = 1) as verdict,
      max(attempt.signature) filter (where attempt.newest = 1 and attempt.verdict is not null) as signature,
      bool_or(attempt.provenance = 'pending') as pending,
      bool_or(attempt.provenance = 'unavailable') as unavailable,
      bool_or(attempt.provenance = 'estimated') as estimated,
      sum(attempt.observed_usd) filter (where attempt.provenance = 'measured') as measured_usd,
      sum(attempt.observed_usd) filter (where attempt.provenance = 'estimated') as estimated_usd
    from attempts attempt group by attempt.trial_id
  )
  select cell.trial_id,cell.task_revision_id,cell.candidate_key,cell.repetition,cell.seed,cell.timeout_ms,cell.eligibility,cell.disposition,
    cell.started,cell.comparable,case when cell.comparable then judge.verdict end,
    case when cell.comparable then judge.signature end,
    cell.comparable and cell.disposition in ('failed','timed_out'),
    cell.disposition in ('pending','running') or coalesce(selected.job_status in ('queued','claimed'),false) or admission.pending,
    case when cell.execution_provenance = 'measured' then cell.execution_actual_usd + coalesce(judge.measured_usd,0)
      else judge.measured_usd end,
    case when cell.execution_provenance = 'estimated' then cell.execution_actual_usd + coalesce(judge.estimated_usd,0)
      else judge.estimated_usd end,
    state.cost_state,
    case when state.cost_state = 'priced' then cell.priced_execution_usd end,
    case state.cost_state when 'measured' then cell.execution_actual_usd + coalesce(judge.measured_usd,0)
      when 'priced' then cell.priced_execution_usd + coalesce(judge.measured_usd,0) end,
    case when state.cost_state = 'priced' then cell.price_revision_id end
  from cells cell left join selected_jobs selected using (trial_id) left join judge using (trial_id)
  cross join lateral (
    select case when cell.execution_provenance = 'unavailable' and cell.priced_execution_usd is not null then 'priced'
      else cell.execution_provenance end as provenance
  ) execution
  cross join lateral (
    -- Result adoption and judge admission are separate transactions. A ready
    -- exact output is still pending in the interval between them.
    select case when cell.comparable and cell.disposition = 'succeeded' and selected.job_id is null then exists (
      select 1 from internal.factory_benchmark_evaluation_outputs output cross join judge_admission policy
      where (output.workspace_id,output.factory_id,output.experiment_id,output.trial_id,output.run_id,output.result_digest) =
        (p_workspace_id,p_factory_id,p_experiment_id,cell.trial_id,cell.run_id,cell.result_digest)
        and jsonb_array_length(internal.factory_benchmark_evaluation_evidence(output,policy.definition,false)) =
          jsonb_array_length(policy.definition->'requiredEvidence')
    ) else false end as pending
  ) admission
  cross join lateral (
    select case
      when execution.provenance = 'unavailable' or judge.unavailable then 'unavailable'
      when cell.disposition in ('pending','running') or judge.pending or selected.job_status in ('queued','claimed')
        or admission.pending then 'pending'
      when not cell.started then 'never_started'
      when p_scorer_revision_id is not null and cell.disposition = 'succeeded' and selected.job_id is null then 'unavailable'
      when execution.provenance = 'estimated' or judge.estimated then 'estimated'
      when execution.provenance = 'measured' then 'measured'
      when execution.provenance = 'priced' then 'priced'
      else 'unavailable' end as cost_state
  ) state;
$function$;
