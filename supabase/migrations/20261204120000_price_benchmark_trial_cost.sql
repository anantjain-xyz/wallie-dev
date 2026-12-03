-- Workspace-entered model prices turn a benchmark trial's measured tokens into
-- a "priced" dollar cost. Priced cost is its own provenance: it never becomes
-- measured cost, never feeds schedule budgets or spend accounting, and only
-- exists for comparisons frozen after a price was saved for the candidate's
-- exact canonical model key.

create table public.benchmark_model_price_revisions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  model_key text not null check (length(model_key) between 1 and 200 and model_key = btrim(model_key)),
  revision bigint not null check (revision > 0),
  -- USD per million tokens with at most six decimal places. Values are exact
  -- numerics; nothing is stored as a float or rounded on write.
  input_usd_per_million numeric not null
    check (input_usd_per_million between 0 and 100000 and input_usd_per_million = round(input_usd_per_million, 6)),
  cached_input_usd_per_million numeric
    check (cached_input_usd_per_million between 0 and 100000
      and cached_input_usd_per_million = round(cached_input_usd_per_million, 6)),
  output_usd_per_million numeric not null
    check (output_usd_per_million between 0 and 100000 and output_usd_per_million = round(output_usd_per_million, 6)),
  source_note text not null check (length(source_note) between 1 and 200 and source_note = btrim(source_note)),
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  unique (workspace_id, model_key, revision),
  unique (workspace_id, id)
);
create table public.benchmark_model_prices (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  model_key text not null,
  current_revision_id uuid not null,
  revision bigint not null check (revision > 0),
  primary key (workspace_id, model_key),
  foreign key (workspace_id, current_revision_id)
    references public.benchmark_model_price_revisions(workspace_id, id) on delete cascade
);
create index benchmark_model_prices_revision_idx on public.benchmark_model_prices(current_revision_id);

alter table public.benchmark_model_price_revisions enable row level security;
alter table public.benchmark_model_prices enable row level security;
revoke all on public.benchmark_model_price_revisions, public.benchmark_model_prices
  from public, anon, authenticated, service_role;
grant select on public.benchmark_model_price_revisions, public.benchmark_model_prices to authenticated, service_role;
create policy benchmark_model_price_revisions_read on public.benchmark_model_price_revisions for select to authenticated
  using (workspace_id in (select internal.current_user_workspace_ids()));
create policy benchmark_model_prices_read on public.benchmark_model_prices for select to authenticated
  using (workspace_id in (select internal.current_user_workspace_ids()));

create function internal.guard_benchmark_model_price()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  revision public.benchmark_model_price_revisions;
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.workspaces where id = old.workspace_id) then return old; end if;
    raise exception 'Benchmark model price history is immutable.' using errcode = '23514';
  end if;
  if tg_table_name = 'benchmark_model_price_revisions' then
    if tg_op = 'UPDATE' then raise exception 'Benchmark model price history is immutable.' using errcode = '23514'; end if;
    return new;
  end if;
  select * into revision from public.benchmark_model_price_revisions where id = new.current_revision_id;
  if (revision.workspace_id, revision.model_key, revision.revision) is distinct from
      (new.workspace_id, new.model_key, new.revision)
    or (tg_op = 'UPDATE' and ((new.workspace_id, new.model_key) is distinct from (old.workspace_id, old.model_key)
      or new.revision <= old.revision)) then
    raise exception 'Benchmark model price revision does not match the current price.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function internal.guard_benchmark_model_price() from public, anon, authenticated, service_role;
create trigger guard_benchmark_model_price_revisions before insert or update or delete
  on public.benchmark_model_price_revisions for each row execute function internal.guard_benchmark_model_price();
create trigger guard_benchmark_model_prices before insert or update or delete
  on public.benchmark_model_prices for each row execute function internal.guard_benchmark_model_price();

-- Prices arrive as decimal strings so no client float conversion is involved.
create function internal.benchmark_model_price_value(p_value text, p_required boolean)
returns numeric language plpgsql immutable set search_path = '' as $$
begin
  if p_value is null then
    if p_required then raise exception 'Invalid benchmark model price.' using errcode = '22023'; end if;
    return null;
  end if;
  if p_value !~ '^[0-9]{1,6}(\.[0-9]{1,6})?$' or p_value::numeric > 100000 then
    raise exception 'Invalid benchmark model price.' using errcode = '22023';
  end if;
  return p_value::numeric;
end;
$$;
revoke all on function internal.benchmark_model_price_value(text, boolean) from public, anon, authenticated, service_role;

create function public.save_benchmark_model_price(
  p_workspace_id uuid, p_actor_user_id uuid, p_model_key text, p_expected_revision bigint,
  p_input_usd_per_million text, p_output_usd_per_million text, p_source_note text,
  p_cached_input_usd_per_million text default null
) returns public.benchmark_model_price_revisions
language plpgsql security definer set search_path = '' as $$
declare
  current_price public.benchmark_model_prices;
  result public.benchmark_model_price_revisions;
  input_price numeric := internal.benchmark_model_price_value(p_input_usd_per_million, true);
  cached_price numeric := internal.benchmark_model_price_value(p_cached_input_usd_per_million, false);
  output_price numeric := internal.benchmark_model_price_value(p_output_usd_per_million, true);
begin
  perform internal.assert_workspace_accepts_work(p_workspace_id);
  perform 1 from public.workspace_members member
    where (member.workspace_id, member.user_id) = (p_workspace_id, p_actor_user_id)
      and member.kind = 'human' and member.is_active and member.role in ('owner', 'admin')
    for share;
  if not found then raise exception 'Active workspace manager required.' using errcode = '42501'; end if;
  if p_model_key is null or length(p_model_key) not between 1 and 200 or p_model_key <> btrim(p_model_key)
    or p_source_note is null or length(p_source_note) not between 1 and 200 or p_source_note <> btrim(p_source_note) then
    raise exception 'Invalid benchmark model price.' using errcode = '22023';
  end if;
  -- Serialize the compare-and-swap for one model, including its first save.
  perform pg_advisory_xact_lock(hashtextextended('benchmark-model-price:' || p_workspace_id::text || ':' || p_model_key, 0));
  select * into current_price from public.benchmark_model_prices price
    where (price.workspace_id, price.model_key) = (p_workspace_id, p_model_key);
  if p_expected_revision is null or p_expected_revision <> coalesce(current_price.revision, 0) then
    raise exception 'The model price changed. Reload before saving.' using errcode = 'PT409';
  end if;
  insert into public.benchmark_model_price_revisions(workspace_id, model_key, revision, input_usd_per_million,
    cached_input_usd_per_million, output_usd_per_million, source_note, created_by)
  values (p_workspace_id, p_model_key, coalesce(current_price.revision, 0) + 1, input_price, cached_price,
    output_price, p_source_note, p_actor_user_id)
  returning * into result;
  insert into public.benchmark_model_prices(workspace_id, model_key, current_revision_id, revision)
  values (p_workspace_id, p_model_key, result.id, result.revision)
  on conflict (workspace_id, model_key) do update
    set current_revision_id = excluded.current_revision_id, revision = excluded.revision;
  return result;
end;
$$;
revoke all on function public.save_benchmark_model_price(uuid, uuid, text, bigint, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.save_benchmark_model_price(uuid, uuid, text, bigint, text, text, text, text)
  to service_role;

-- Exact priced cost. Every token category is priced explicitly:
--   uncached input tokens  -> input price
--   cached input tokens    -> cached-input price, or the input price when none was entered
--   output tokens (including reasoning tokens) -> output price
-- A null cached count means the usage did not separate cached input; every
-- input token is then billed at the input price. Missing or inconsistent
-- counts return null (unavailable), never zero. The result is exact: integer
-- tokens times prices with at most six decimals, divided by one million, has at
-- most twelve decimal places, so no rounding occurs.
create function internal.benchmark_model_priced_cost_usd(
  p_price public.benchmark_model_price_revisions, p_input_tokens bigint, p_cached_input_tokens bigint,
  p_output_tokens bigint
) returns numeric language sql immutable set search_path = '' as $$
  select case
    when p_price.id is null or p_input_tokens is null or p_output_tokens is null
      or p_input_tokens < 0 or p_output_tokens < 0 or p_cached_input_tokens < 0
      or p_cached_input_tokens > p_input_tokens then null
    else ((p_input_tokens - coalesce(p_cached_input_tokens, 0)) * p_price.input_usd_per_million
      + coalesce(p_cached_input_tokens, 0) * coalesce(p_price.cached_input_usd_per_million, p_price.input_usd_per_million)
      + p_output_tokens * p_price.output_usd_per_million) / 1000000::numeric
  end;
$$;
revoke all on function internal.benchmark_model_priced_cost_usd(public.benchmark_model_price_revisions, bigint, bigint, bigint)
  from public, anon, authenticated, service_role;

-- Pin the current price when the comparison is frozen. Candidate rows are
-- already immutable, so a later price save never changes this experiment.
alter table public.factory_benchmark_experiment_candidates
  add column price_revision_id uuid,
  add constraint factory_benchmark_experiment_candidates_price_fkey foreign key (workspace_id, price_revision_id)
    references public.benchmark_model_price_revisions(workspace_id, id) on delete cascade,
  add constraint factory_benchmark_experiment_candidates_price_model_check
    check (price_revision_id is null or canonical_model_key is not null);
create index factory_benchmark_experiment_candidates_price_idx
  on public.factory_benchmark_experiment_candidates(price_revision_id) where price_revision_id is not null;

create function internal.pin_factory_benchmark_candidate_price()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.price_revision_id := null;
  if new.canonical_model_key is not null then
    select price.current_revision_id into new.price_revision_id from public.benchmark_model_prices price
      where (price.workspace_id, price.model_key) = (new.workspace_id, new.canonical_model_key);
  end if;
  return new;
end;
$$;
revoke all on function internal.pin_factory_benchmark_candidate_price() from public, anon, authenticated, service_role;
create trigger pin_factory_benchmark_candidate_price before insert on public.factory_benchmark_experiment_candidates
  for each row execute function internal.pin_factory_benchmark_candidate_price();

-- @@ redefined functions @@
-- Frontier facts gain the priced execution share, the complete known cost, and
-- the pinned price revision. The result type changes, so both readers are
-- recreated. Every previous column keeps its exact previous value.
drop function internal.factory_benchmark_frontier_trial_facts(uuid,uuid,uuid,uuid);
drop function internal.factory_benchmark_frontier_trial_facts(uuid,uuid,uuid,uuid,text);
create function internal.factory_benchmark_frontier_trial_facts(
  p_workspace_id uuid,p_factory_id uuid,p_experiment_id uuid,p_scorer_revision_id uuid,p_candidate_key text
) returns table (
  trial_id uuid,task_revision_id uuid,candidate_key text,repetition integer,seed integer,timeout_ms integer,eligibility text,disposition text,
  started boolean,comparable boolean,verdict text,judge_signature text,known_nonpass boolean,open_work boolean,
  measured_usd numeric,estimated_usd numeric,cost_state text,priced_usd numeric,cost_usd numeric,price_revision_id uuid
) language sql stable set search_path = '' as $$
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
      coalesce(trial.runner_revision = 'openai-responses-v1' and fact.started and trial.attempt_count is not null
        and (trial.effective_execution_digest,trial.inference_connection_revision) =
          (candidate.candidate_key,candidate.live_inference_connection_revision)
        and candidate.worker_runtime = 'workerd' and candidate.canonical_model_key like 'openai/%'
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
$$;
revoke all on function internal.factory_benchmark_frontier_trial_facts(uuid,uuid,uuid,uuid,text)
  from public, anon, authenticated, service_role;

create function internal.factory_benchmark_frontier_trial_facts(
  p_workspace_id uuid,p_factory_id uuid,p_experiment_id uuid,p_scorer_revision_id uuid
) returns table (
  trial_id uuid,task_revision_id uuid,candidate_key text,repetition integer,seed integer,timeout_ms integer,eligibility text,disposition text,
  started boolean,comparable boolean,verdict text,judge_signature text,known_nonpass boolean,open_work boolean,
  measured_usd numeric,estimated_usd numeric,cost_state text,priced_usd numeric,cost_usd numeric,price_revision_id uuid
) language sql stable set search_path = '' as $$
  select * from internal.factory_benchmark_frontier_trial_facts(p_workspace_id,p_factory_id,p_experiment_id,p_scorer_revision_id,null::text);
$$;
revoke all on function internal.factory_benchmark_frontier_trial_facts(uuid,uuid,uuid,uuid)
  from public, anon, authenticated, service_role;

-- The frontier ranks complete measured-or-priced cost and labels an aggregate
-- with any priced trial as priced. Reason codes stay stable for compatibility.
create or replace function public.read_factory_benchmark_frontier(
  p_workspace_id uuid,p_factory_id uuid,p_experiment_id uuid,p_actor_user_id uuid,
  p_scorer_revision_id uuid default null,p_after_candidate_key text default null,p_limit integer default 50,
  p_quality_floor_bps integer default 8000,p_min_resolved_trials integer default 2
) returns jsonb language plpgsql stable security definer set search_path = '' set timezone = 'UTC' as $$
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
          and observed.pass * 10000 < frozen.slot_count * p_quality_floor_bps then 'below_quality_floor' end
      ],null) as reasons
    from public.factory_benchmark_experiment_candidates candidate
    join counts observed on observed.candidate_key = candidate.candidate_key
    left join repeated spread on spread.candidate_key = candidate.candidate_key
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
    'cohort',jsonb_build_object('plannedTrialCount',experiment.expected_trial_count,'eligibleTrialCount',experiment.eligible_trial_count,
      'excludedTrialCount',experiment.ineligible_trial_count,'eligibleSlotCount',frozen.slot_count,'taskRevisionCount',frozen.tasks,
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
          'plannedHarness',rival.harness,'plannedModel',rival.model) end) order by item.position nulls last,item.candidate_key)
      from visible item left join classifications rival on rival.candidate_key = item.dominator_key
      left join winners winner on winner.candidate_key = item.candidate_key),'[]'::jsonb),
    'nextCursor',(select jsonb_build_object('candidateKey',candidate_key) from boundary)) into payload
  from public.factory_benchmark_suite_revisions suite cross join scope_counts frozen cross join decision outcome
  where (suite.workspace_id,suite.factory_id,suite.id) = (p_workspace_id,p_factory_id,experiment.suite_revision_id);
  return payload;
end;
$$;

-- Routing admission treats priced evidence as available cost for maxMeanCostUsd.
create or replace function internal.factory_model_routing_evidence_reason(
  workspace_id uuid, factory_id uuid, experiment_id uuid, candidate_key text, scorer_revision_ref text,
  constraints jsonb
) returns text language plpgsql stable set search_path = '' as $$
declare
  scorer_ids uuid[];
  coverage record;
  latency_coverage record;
  max_cost numeric;
  max_latency integer;
begin
  if jsonb_typeof(constraints) is distinct from 'object'
    or not (constraints ?& array['qualityFloorBps','minResolvedTrials','maxMeanCostUsd','maxLatencyMs','minConfidenceBps'])
    or not coalesce(pg_input_is_valid(constraints->>'qualityFloorBps', 'integer'), false)
    or not coalesce(pg_input_is_valid(constraints->>'minResolvedTrials', 'integer'), false)
    or jsonb_typeof(constraints->'maxMeanCostUsd') not in ('number', 'null')
    or (constraints->>'maxLatencyMs' is not null and not pg_input_is_valid(constraints->>'maxLatencyMs', 'integer')) then
    return 'invalid_policy';
  end if;
  max_cost := (constraints->>'maxMeanCostUsd')::numeric;
  max_latency := (constraints->>'maxLatencyMs')::integer;
  if (constraints->>'qualityFloorBps')::integer not between 0 and 10000
    or (constraints->>'minResolvedTrials')::integer not between 2 and 10000
    or max_cost < 0 or max_latency < 1 then return 'invalid_policy'; end if;
  select array_agg(dimension.scorer_revision_id) into scorer_ids
  from public.factory_benchmark_evaluation_dimensions dimension
  where (dimension.workspace_id, dimension.factory_id, dimension.experiment_id) =
    (factory_model_routing_evidence_reason.workspace_id, factory_model_routing_evidence_reason.factory_id,
     factory_model_routing_evidence_reason.experiment_id)
    and (scorer_revision_ref is null or dimension.scorer_revision_id::text = scorer_revision_ref);
  if cardinality(scorer_ids) is distinct from 1 then return 'evidence_unavailable'; end if;

  select count(*) as eligible,
    count(*) filter (where cell.comparable and (cell.known_nonpass or cell.verdict is not null)) as resolved,
    count(*) filter (where cell.comparable and cell.verdict = 'pass') as passed,
    count(distinct cell.judge_signature) as judge_profiles,
    count(*) filter (where cell.verdict is not null and cell.judge_signature is null) as unverified,
    count(*) filter (where cell.cost_state in ('measured','priced') and cell.cost_usd is not null) as measured,
    avg(cell.cost_usd) filter (where cell.cost_state in ('measured','priced')) as mean_cost,
    coalesce(bool_or(cell.open_work), false) as pending
  into coverage
  from internal.factory_benchmark_frontier_trial_facts(workspace_id, factory_id, experiment_id, scorer_ids[1], candidate_key) cell
  where cell.eligibility = 'eligible' and cell.candidate_key = factory_model_routing_evidence_reason.candidate_key;
  if coverage.pending or coverage.eligible = 0 or coverage.resolved <> coverage.eligible
    or coverage.unverified > 0 or coverage.judge_profiles > 1 then
    return 'evidence_unavailable';
  end if;
  if coverage.resolved < (constraints->>'minResolvedTrials')::integer
    or coverage.passed * 10000 < coverage.eligible * (constraints->>'qualityFloorBps')::integer then
    return 'threshold_not_met';
  end if;
  if max_cost is not null then
    if coverage.measured <> coverage.eligible then return 'cost_unavailable'; end if;
    if coverage.mean_cost > max_cost then return 'threshold_not_met'; end if;
  end if;
  if max_latency is not null then
    select count(fact.wall_runtime_ms) as measured,
      ceil(percentile_cont(0.95) within group (order by fact.wall_runtime_ms)) as p95
    into latency_coverage
    from internal.factory_benchmark_comparison_trial_facts(workspace_id, factory_id, experiment_id, statement_timestamp(), candidate_key) fact
    where fact.eligibility = 'eligible' and fact.candidate_key = factory_model_routing_evidence_reason.candidate_key;
    if latency_coverage.measured <> coverage.eligible then return 'latency_unavailable'; end if;
    if latency_coverage.p95 > max_latency then return 'threshold_not_met'; end if;
  end if;
  if constraints->>'minConfidenceBps' is not null then return 'confidence_unavailable'; end if;
  return null;
end;
$$;

-- Draft routing change accepts measured or priced cost and records priced
-- provenance with the pinned price revision. Estimated cost stays rejected.
create or replace function internal.qualify_factory_routing_draft(
  p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_experiment_id uuid,
  p_candidate_key text, p_suite_revision_id uuid, p_scorer_revision_id uuid,
  p_definition jsonb, p_rule_id uuid
) returns jsonb language plpgsql stable set search_path = '' set timezone = 'UTC' as $$
declare
  experiment public.factory_benchmark_experiments;
  suite public.factory_benchmark_suite_revisions;
  candidate public.factory_benchmark_experiment_candidates;
  scorer public.factory_scorer_revisions;
  candidate_definition jsonb;
  rule jsonb;
  task_class_name text;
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
  if suite.id is distinct from p_suite_revision_id or exists (
    select 1 from public.factory_benchmark_suite_revisions newer
    where (newer.workspace_id, newer.factory_id, newer.suite_id) = (p_workspace_id, p_factory_id, suite.suite_id)
      and newer.revision_number > suite.revision_number
  ) then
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
  select entry.value->>'name' into task_class_name
    from jsonb_array_elements(p_definition#>'{modelRouting,taskClasses}') entry
    where entry.value->>'id' = rule->>'taskClassId';
  if candidate_definition is null or
    task_class_name is null or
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
  frontier := public.read_factory_benchmark_frontier(p_workspace_id, p_factory_id,
    p_experiment_id, p_actor_user_id, scorer.id, null, 100,
    (limits->>'qualityFloorBps')::integer, (limits->>'minResolvedTrials')::integer);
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
    else jsonb_build_object('measuredMeanCostUsd', observed#>>'{cost,meanCostUsd}') end;
end;
$$;
