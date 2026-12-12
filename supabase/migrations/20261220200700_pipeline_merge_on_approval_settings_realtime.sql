-- Migration: pipeline_merge_on_approval_settings_realtime
--
-- An open session view shows whether approving the final stage merges the PR.
-- Publish the per-pipeline setting so that view re-reads its answer when a
-- manager turns merge on approval on or off. RLS (workspace members) still
-- decides which rows a subscriber receives.

set lock_timeout = '5s';

alter publication supabase_realtime add table only public.pipeline_merge_on_approval_settings;
