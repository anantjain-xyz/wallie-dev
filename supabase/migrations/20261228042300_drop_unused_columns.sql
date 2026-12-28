-- Migration: drop_unused_columns
--
-- Columns that nothing reads and whose values are constant, null in every row, or
-- kept in another table.

set lock_timeout = '5s';

-- The Linear stage targets moved to factory_linear_stage_routing, which received
-- each workspace's values for its default factory when it was created. Every
-- reader and writer has used that table since.
alter table public.workspace_linear_routing
  -- Now factory_linear_stage_routing.rework_stage_slug.
  -- squawk-ignore ban-drop-column
  drop column rework_stage_slug restrict,
  -- Now factory_linear_stage_routing.land_stage_slug.
  -- squawk-ignore ban-drop-column
  drop column land_stage_slug restrict,
  -- Now factory_linear_stage_routing.rework_stage_id.
  -- squawk-ignore ban-drop-column
  drop column rework_stage_id restrict,
  -- Now factory_linear_stage_routing.land_stage_id.
  -- squawk-ignore ban-drop-column
  drop column land_stage_id restrict;

alter table public.session_review_repairs
  -- A CHECK allows only 'system'.
  -- squawk-ignore ban-drop-column
  drop column actor_kind restrict;

-- Only a function that the app never called could set these, and it was dropped
-- before the baseline. No function that queues a delivery sets them.
alter table internal.connector_outbound_deliveries
  -- Null in every row.
  -- squawk-ignore ban-drop-column
  drop column actor_link_id restrict,
  -- Null in every row.
  -- squawk-ignore ban-drop-column
  drop column actor_kind restrict,
  -- Null in every row.
  -- squawk-ignore ban-drop-column
  drop column initiating_member_id restrict,
  -- Null in every row.
  -- squawk-ignore ban-drop-column
  drop column initiating_service_principal_id restrict;
