-- Migration: restore_reopened_workspace_setup
--
-- Choosing another repository after setup had finished used to set the setup back
-- to in progress, and no session could start until it was finished again. The app
-- no longer does that. This finishes the setups that are still reopened that way:
-- `completed_at` is only ever set by finishing setup, and nothing clears it.
--
-- The Verify checks read the chosen repository itself, and a session in it still
-- needs a passing sandbox check, so neither is waived here.

set lock_timeout = '5s';

-- One row per workspace, so this is a single short statement.
update public.workspace_onboarding
set
  status = 'completed',
  dismissed_at = null,
  -- Finished setup has every step completed unless it was skipped. The reopening
  -- cleared these, and finished setup offers no way to record them again.
  completed_steps = array(
    select step
    from unnest(
      array['github', 'repository', 'pipeline', 'linear', 'sandbox', 'runtime', 'verify']
    ) with ordinality as steps(step, position)
    where step <> all (skipped_steps)
    order by position
  )
where completed_at is not null
  and status <> 'completed';
