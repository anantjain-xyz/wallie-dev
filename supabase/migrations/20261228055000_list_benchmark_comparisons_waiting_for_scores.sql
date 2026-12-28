-- Migration: list_benchmark_comparisons_waiting_for_scores
--
-- The benchmark lists knew only how many trials had ended, so they called a
-- comparison complete while its own page still waited for scores.
--
-- list_factory_benchmark_comparisons_awaiting_scores says which comparisons
-- still wait for a score, by the same rule the comparison page uses
-- (open_work in factory_benchmark_frontier_trial_facts). It is a new function
-- because released web code refuses extra fields from
-- list_factory_benchmark_comparisons.

set lock_timeout = '5s';

create function public.list_factory_benchmark_comparisons_awaiting_scores(
  p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_experiment_ids uuid[]
) returns uuid[]
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare result uuid[];
begin
  perform internal.assert_checkpoint_publication_service();
  if internal.factory_benchmark_comparison_manager(p_workspace_id,p_factory_id,p_actor_user_id) is null
  then raise exception 'Factory comparison is unavailable.' using errcode = '42501'; end if;
  if not coalesce(cardinality(p_experiment_ids) <= 50,false)
  then raise exception 'Invalid comparison list.' using errcode = '22023'; end if;

  with unscored as materialized (
    -- Only a successful trial is scored. Finished comparisons, usually most of
    -- the list, have a settled job for each one and skip the full trial read.
    select schedule.experiment_id,dimension.scorer_revision_id
    from public.factory_benchmark_schedules schedule
    join public.factory_benchmark_evaluation_dimensions dimension using (workspace_id,factory_id,experiment_id)
    where (schedule.workspace_id,schedule.factory_id) = (p_workspace_id,p_factory_id)
      and schedule.experiment_id = any(p_experiment_ids) and schedule.state in ('active','paused')
      and exists (
        select 1 from public.factory_benchmark_schedule_trials scheduled
        join public.factory_benchmark_trials trial on (trial.workspace_id,trial.factory_id,trial.id,trial.run_id) =
          (scheduled.workspace_id,scheduled.factory_id,scheduled.trial_id,scheduled.run_id)
        where (scheduled.workspace_id,scheduled.factory_id,scheduled.experiment_id) =
          (p_workspace_id,p_factory_id,schedule.experiment_id)
          and trial.status = 'success'
          and not exists (
            select 1 from public.factory_scorer_sample_receipts sample
            join public.factory_evaluation_jobs job on job.sample_receipt_id = sample.id and job.source_attempt_id is null
            where (sample.benchmark_trial_id,sample.scorer_revision_id) = (trial.id,dimension.scorer_revision_id)
              and job.status in ('succeeded','failed','canceled')
          )
      )
  )
  select coalesce(array_agg(distinct waiting.experiment_id),'{}'::uuid[]) into result
  from unscored waiting
  where exists (
    select 1 from internal.factory_benchmark_frontier_trial_facts(p_workspace_id,p_factory_id,
      waiting.experiment_id,waiting.scorer_revision_id) fact
    where fact.eligibility = 'eligible' and fact.disposition = 'succeeded' and fact.open_work
  );
  return result;
end;
$$;

comment on function public.list_factory_benchmark_comparisons_awaiting_scores(uuid, uuid, uuid, uuid[]) is
  'Which of these comparisons have a finished trial whose score from any frozen scorer is still to come.';

revoke all on function public.list_factory_benchmark_comparisons_awaiting_scores(uuid, uuid, uuid, uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.list_factory_benchmark_comparisons_awaiting_scores(uuid, uuid, uuid, uuid[])
  to service_role;
