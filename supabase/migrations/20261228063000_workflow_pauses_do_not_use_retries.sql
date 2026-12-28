-- Migration: workflow_pauses_do_not_use_retries
--
-- Pausing a workflow cancels a running claim, and resume queues the same job for its
-- next claim. The retry decision charged the interrupted claim as a failure, so each
-- pause cost the job one retry and lengthened its next backoff. With a limit of two,
-- one pause made the first real failure final. Claims that a pause interrupted are now
-- left out of the count, as release deferrals already are and as the
-- RetryLimitExceeded monitor already does.
--
-- Resume receipts have always recorded the job and its next claim, so jobs resumed
-- before this migration are counted correctly too. Signature, grants, claim numbers
-- and execution budgets are unchanged.

set lock_timeout = '5s';

create or replace function internal.git_continuity_effective_attempt_count(p_job_id uuid, p_workspace_id uuid, p_session_id uuid, p_attempt_count integer)
 returns integer
 language plpgsql
 stable security definer
 set search_path to ''
as $$
declare uncharged_claims integer;
begin
  perform internal.assert_checkpoint_publication_service();
  select count(*)::integer into uncharged_claims from (
    select deferral.attempt_count from internal.session_job_release_deferrals deferral
    where deferral.job_id = p_job_id and deferral.workspace_id = p_workspace_id
      and deferral.session_id = p_session_id and deferral.attempt_count <= p_attempt_count
    union
    -- A resume receipt names the next claim. The pause interrupted the one before.
    select (resumed.entry->>'attemptCount')::integer - 1
    from internal.factory_workflow_lifecycle_commands command
    cross join lateral jsonb_array_elements(command.receipt->'resumed') resumed(entry)
    where command.root_session_id = internal.find_factory_workflow_lifecycle_root(p_session_id)
      and command.action = 'resume' and resumed.entry->>'jobId' = p_job_id::text
      and (resumed.entry->>'attemptCount')::integer <= p_attempt_count
  ) uncharged;
  -- Distinct positive claim numbers <= p_attempt_count bound the subtraction.
  -- Never add credits to p_max_retries, which could overflow its integer range.
  return greatest(0, p_attempt_count - uncharged_claims);
end;
$$;
