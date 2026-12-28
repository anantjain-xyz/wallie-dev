-- Migration: backfill_run_requester_kind
--
-- Fills `requester_kind` for runs from before 20261228005600 that name no member.
-- Runs that still name one need nothing: the trigger records 'human' if that
-- member is deleted later.
--
-- The evidence, strongest first: the requester stored with a feedback batch; the
-- service account that created the session, for the session's first job; the
-- requester in the immutable `job.queued` observation; and an automatic review
-- repair. Batches and observations keep the member id after a deletion. A run without any
-- of them stays null, which the run card shows as "Not recorded".
--
-- Finished runs go first, so runs that a worker still updates are locked only
-- briefly at the end. The second pass takes every run that is left, including one
-- that finished in between. Only these two columns and `updated_at` change.

set lock_timeout = '5s';

create function pg_temp.backfill_run_requesters(p_finished_only boolean) returns void language sql as $$
  with unnamed as (
    select run.id, run.agent_job_id, run.session_id, run.workspace_id
    from public.agent_runs run
    where run.triggered_by_member_id is null and run.requester_kind is null and run.agent_job_id is not null
      and not (p_finished_only and run.status in ('queued', 'started', 'running'))
  ), evidence as (
    select unnamed.id,
      coalesce(
        feedback.requested_by_service_principal_id,
        case when not exists (
          select 1 from public.agent_jobs earlier
          where earlier.session_id = unnamed.session_id
            and (earlier.created_at, earlier.id) < (job.created_at, job.id)
        ) then session.creator_service_principal_id end,
        observed.actor_service_principal_id
      ) as service_principal_id,
      num_nonnulls(feedback.requested_by_member_id, observed.actor_member_id) > 0 as by_human,
      observed.id is not null or exists (
        select 1 from public.session_review_repairs repair
        where repair.session_id = unnamed.session_id and repair.job_id = unnamed.agent_job_id
      ) as by_system
    from unnamed
    join public.agent_jobs job on job.id = unnamed.agent_job_id
    join public.sessions session on session.id = unnamed.session_id
    left join lateral (
      select batch.requested_by_member_id, batch.requested_by_service_principal_id from public.artifact_feedback_batches batch
      where batch.session_id = unnamed.session_id and batch.job_id = unnamed.agent_job_id and batch.job_created
      limit 1
    ) feedback on true
    left join internal.factory_outcome_observations observed
      on (observed.workspace_id, observed.factory_id, observed.event_type, observed.source_kind, observed.source_key) =
        (unnamed.workspace_id, session.factory_id, 'job.queued', 'job', unnamed.agent_job_id::text || ':1')
  )
  update public.agent_runs run
  set requester_kind = case
      when evidence.service_principal_id is not null then 'service'
      when evidence.by_human then 'human'
      else 'system'
    end,
    requester_service_principal_id = evidence.service_principal_id
  from evidence
  where run.id = evidence.id and run.requester_kind is null
    and (evidence.service_principal_id is not null or evidence.by_human or evidence.by_system);
$$;

select pg_temp.backfill_run_requesters(true);
select pg_temp.backfill_run_requesters(false);
-- The function is private to this migration's session, so no client can call it.
-- squawk-ignore ban-drop-function
drop function pg_temp.backfill_run_requesters(boolean);

alter table public.agent_runs validate constraint agent_runs_requester_kind_check;
alter table public.agent_runs validate constraint agent_runs_requester_service_check;
