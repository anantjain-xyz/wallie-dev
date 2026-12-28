-- Migration: drop_redundant_constraints
--
-- Each constraint below rejects nothing that another constraint on the same
-- table does not already reject. No foreign key, ON CONFLICT clause or
-- constraint-name check uses any of them.

set lock_timeout = '5s';

-- `id` is the primary key, so adding columns to it cannot make it more unique.
-- The one foreign key into this table uses
-- factory_improvement_adoptions_routing_source_key.
alter table internal.factory_improvement_adoptions
  -- Implied by the primary key; see above.
  -- squawk-ignore ban-drop-constraint
  drop constraint factory_improvement_adoptions_workspace_id_factory_id_id_key;

alter table public.bot_notes
  -- Implied by the primary key on `id`. Nothing references bot_notes.
  -- squawk-ignore ban-drop-constraint
  drop constraint bot_notes_id_bot_id_key;

alter table internal.factory_failure_cohort_reviews
  -- factory_failure_cohort_reviews_check pairs each of the same three actions
  -- with its disposition, and both columns are not null.
  -- squawk-ignore ban-drop-constraint
  drop constraint factory_failure_cohort_reviews_action_check;

alter table public.benchmark_model_prices
  -- The key to benchmark_model_price_revisions (workspace_id, id) is not null
  -- and cascades, and a revision has the same key to workspaces. So a price
  -- still needs an existing workspace and is still deleted with it.
  -- squawk-ignore ban-drop-constraint
  drop constraint benchmark_model_prices_workspace_id_fkey;
