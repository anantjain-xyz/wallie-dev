-- Migration: drop_workspace_run_retention
--
-- Run retention limits are per factory. The migration that created
-- factory_run_retention copied each workspace's limits to every factory it had,
-- and nothing has read or written the workspace table since.
-- internal.revoke_run_exports_for_retention_policy stays: factory_run_retention
-- uses it.

set lock_timeout = '5s';

-- The save function has only refused calls since that copy.
-- squawk-ignore ban-drop-function
drop function public.save_workspace_run_retention(uuid, uuid, jsonb, boolean, integer, integer, integer) restrict;

-- The limits live in public.factory_run_retention.
-- squawk-ignore ban-drop-table
drop table public.workspace_run_retention restrict;
