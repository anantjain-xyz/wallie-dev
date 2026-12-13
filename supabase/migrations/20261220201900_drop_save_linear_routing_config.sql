-- Migration: drop_save_linear_routing_config
--
-- Retire the combined Linear routing save. `save_linear_routing_config` saved
-- the workspace status mappings and the default factory's stage routing in one
-- call; only onboarding used it, and onboarding stopped sending Linear routing
-- in #1262. Every browser session loaded before that deploy is gone, and the
-- route no longer accepts the combined payload, so nothing calls it.
--
-- What stays: `save_linear_status_mappings` (Workspace → Integrations) and
-- `save_factory_linear_stage_routing` / `read_factory_linear_stage_routing`
-- (Factory → Connectors), plus the `workspace_linear_routing` and
-- `factory_linear_stage_routing` tables and their rows. No other function,
-- worker path or script calls the dropped one.

set lock_timeout = '5s';

-- No client calls this function any more (see above): the app's only caller,
-- the combined branch of the Linear routing route, is removed in the same change.
-- squawk-ignore ban-drop-function
drop function public.save_linear_routing_config(uuid, uuid, text, jsonb, text, boolean, uuid);
