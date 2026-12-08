-- Claude Code runs are no longer turn-capped, so the workspace `max_turns`
-- setting has no reader. Remove stored values and the range check that only
-- governed that key.
--
-- `session_attempt_manifests.max_turns` and the `maxTurns` field of
-- `get_run_execution_profile` stay: they record the cap an earlier attempt was
-- launched with. New attempts pin NULL.
delete from public.workspace_agent_config where key = 'max_turns';

alter table public.workspace_agent_config
  drop constraint workspace_agent_config_max_turns;
