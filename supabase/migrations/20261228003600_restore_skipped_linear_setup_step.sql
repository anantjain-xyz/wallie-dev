-- Migration: restore_skipped_linear_setup_step
--
-- Finishing workspace setup used to record every step as completed and empty the
-- skipped steps, so Settings → Verify setup asked for a Linear API key that the
-- workspace had chosen to do without. Finished setup has no Skip button to
-- choose it again.
--
-- The Linear step cannot be completed without a key, so a workspace that finished
-- setup, has no Linear key and never had a session from a Linear issue skipped it.
-- A workspace with such a session had a key and removed it: its row stays as it is.

set lock_timeout = '5s';

update public.workspace_onboarding onboarding
set completed_steps = array_remove(onboarding.completed_steps, 'linear'),
    skipped_steps = array_append(onboarding.skipped_steps, 'linear')
where onboarding.completed_at is not null
  and 'linear' = any (onboarding.completed_steps)
  and 'linear' <> all (onboarding.skipped_steps)
  and not exists (
    select 1 from public.workspace_secrets secret
    where secret.workspace_id = onboarding.workspace_id
      and secret.key = 'LINEAR_API_KEY'
  )
  and not exists (
    select 1 from public.sessions session
    where session.workspace_id = onboarding.workspace_id
      and session.linear_issue_id is not null
  );
