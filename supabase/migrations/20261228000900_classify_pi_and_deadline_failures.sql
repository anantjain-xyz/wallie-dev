-- Migration: classify_pi_and_deadline_failures
--
-- internal.terminal_run_failure recognizes a failed run's cause by the opening
-- words of the error the worker raised. It did not know these sentences, so the
-- run was saved as "could not classify its cause":
--   * Pi: a nonzero CLI exit, a missing provider key, and a run that ended
--     without a completed response.
--   * Deadlines: the workflow join, the Cloudflare execution, and the attempt,
--     agent, validation and finalization time limits.
--   * A ChatGPT sign-in that Codex rejected.
--
-- The rest of the function is unchanged. The second statement corrects runs
-- already saved as unknown.

set lock_timeout = '5s';

CREATE OR REPLACE FUNCTION internal.terminal_run_failure(p_error text) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  with classified as (
    select case
      when p_error ilike 'Session%execution budget exhausted%'
        then 'budget'
      when p_error like 'Checkpoint publication %'
        or p_error like 'Checkpoint candidate expired before adoption.%'
        or p_error like 'Source checkpoint could not be recorded.%'
        or p_error like 'Runtime prompt or credential material cannot be included in a code checkpoint.%'
        or p_error like 'Changed Git LFS files require external payload storage%'
        or p_error like 'Changed Git submodules require separate object storage%'
        or p_error like 'Git content filters or normalization attributes cannot be included%'
        then 'publication'
      when p_error ~ '^Stalled: no activity for [0-9]+s'
        or p_error ~ '^Worker attempt exceeded its [0-9]+ms deadline\.'
        or p_error in ('Worker attempt deadline expired before execution.',
          'Worker attempt deadline expired before dispatch.')
        -- A validation command over its own limit appends which command it was.
        or p_error like 'Wallie validation exceeded its deadline.%'
        or p_error in ('Stalled: claimed job has no execution for this attempt',
          'The workflow join attempt exceeded its deadline.',
          'Cloudflare execution interrupted or reached its deadline.',
          'Wallie attempt exceeded its deadline.',
          'Agent exceeded its handoff deadline; time was reserved for Wallie.',
          'Validation ran out of time: a check in the frozen plan could not finish before the finalization reserve.',
          'Wallie finalization exceeded the attempt deadline.')
        then 'timeout'
      when p_error ~* '^(Codex|Claude Code|Cursor|OpenCode) is not connected'
        or p_error like 'Session has no active human owner in this workspace with a %'
        or p_error='Session has no active human owner in this workspace connected to Cursor.'
        or p_error like 'OpenCode provider % is not connected for user %'
        or p_error like 'Codex authentication needs to be reconnected%'
        or p_error like 'Codex ChatGPT authentication %'
        or p_error in ('The saved ChatGPT Codex sign-in needs to be refreshed. Reconnect Codex in Settings.',
          'The saved ChatGPT Codex sign-in is no longer valid. Reconnect Codex in Settings.')
        or p_error='Cursor needs to be reconnected in Settings.'
        or p_error='The Cursor connection expired. Reconnect Cursor in Settings.'
        or p_error ~* '^The saved (Codex|Claude Code|Cursor|OpenCode) credential'
        or p_error ~* '^(Codex|ClaudeCode|Cursor|OpenCode|Pi)Runner requires (a Codex credential|an Anthropic API key|a Cursor API key|an OpenCode|an API key for provider)'
        or p_error ~* '^Reconnect (Codex|Claude Code|Cursor|OpenCode)'
        then 'credentials'
      when p_error ~ '^Connect (Vercel|E2B|Daytona) before starting Wallie runs\.'
        or p_error ~ '^The saved (Vercel|E2B|Daytona) connection is invalid\.'
        or p_error ~ '^Run a successful (Vercel|E2B|Daytona) capability check for this repository'
        or p_error ~ '^(Vercel|E2B|Daytona) is disabled in this Wallie deployment\.'
        then 'sandbox_configuration'
      when p_error like 'No GitHub installation%'
        or p_error like 'No repository%'
        or p_error like 'Session has no GitHub repository%'
        then 'repository_configuration'
      when p_error like 'Failed to load workspace agent configuration.%'
        or p_error like 'Unknown agent provider:%'
        or p_error like 'Workspace max_turns must %'
        or p_error like 'Workspace default_model must %'
        or p_error like 'OpenCode does not recognize model %'
        then 'agent_configuration'
      when p_error ~* '^(codex|claude|opencode|cursor|pi) CLI exited with code [0-9]+'
        then 'agent_exit'
      when p_error in ('Agent stopped before completing the task.',
        'Agent ended without a successful completion event.',
        'Claude Code ended without a successful result.',
        'Pi ended without a response.',
        'Pi aborted the run.',
        'Pi stopped at the model''s output token limit.')
        or p_error like 'Pi response ended with stop reason "%'
        or p_error like '% did not produce reviewable output. Wallie only received runner bookkeeping, so no artifact was created.'
        then 'agent_incomplete'
      else 'unknown'
    end as code
  )
  select pg_catalog.jsonb_build_object('version',1,'code',code,'category',
    case when code in ('credentials','sandbox_configuration','repository_configuration','agent_configuration') then 'configuration'
      when code='agent_incomplete' then 'agent_exit' else code end)
  from classified;
$$;

-- agent_jobs.last_error is overwritten by each attempt, so it explains a run
-- only while that run is its job's latest attempt and the job stopped on it. A
-- suppressed retry appends one line, which is not part of the run's own error.
with reclassified as (
  select message.id, internal.terminal_run_failure(regexp_replace(job.last_error,
    '\nExecution budget exhausted; no automatic repair was queued\.$', '')) as failure
  from public.agent_run_messages message
  join public.agent_runs run on (run.id, run.workspace_id) = (message.agent_run_id, message.workspace_id)
  join public.agent_jobs job on (job.id, job.workspace_id, job.attempt_count) =
    (run.agent_job_id, run.workspace_id, run.attempt_count)
  where message.kind = 'run_failure'
    and message.message_md = internal.terminal_run_failure(null)::text
    and run.status = 'error' and job.status = 'error'
)
update public.agent_run_messages message set message_md = reclassified.failure::text
from reclassified
where message.id = reclassified.id and reclassified.failure->>'code' <> 'unknown';
