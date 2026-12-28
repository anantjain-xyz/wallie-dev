-- Migration: drop_redundant_indexes
--
-- Each index below is a left prefix, or the same columns, of another full index
-- on its table (named above each drop). The planner can use that other index for
-- the same filters, orders and foreign-key lookups, so the dropped one only cost
-- writes and storage. The two busiest tables follow in the next migration, so
-- their locks are not held while this one waits for a lock.

set lock_timeout = '5s';

-- factory_failure_cohorts_workspace_id_factory_id_id_key: the same columns.
drop index internal.factory_failure_cohorts_access_idx;

-- factory_revert_coverage_workspace_id_factory_id_request_id_key.
drop index internal.factory_revert_coverage_owner_idx;

-- factory_execution_grants_principal_identity_key.
drop index public.factory_execution_grants_scope_idx;

-- pipeline_stages_pipeline_position_unique: the same columns. It is deferrable,
-- which changes when uniqueness is checked, not which scans it can serve.
drop index public.pipeline_stages_pipeline_position_idx;

-- pipelines_factory_idx (workspace_id, factory_id).
drop index public.pipelines_workspace_id_idx;

-- repository_onboarding_status_workspace_repo_unique.
drop index public.repository_onboarding_status_workspace_idx;

-- workspace_repository_profiles_workspace_repo_unique.
drop index public.workspace_repository_profiles_workspace_idx;

-- session_artifacts_unique_version and session_artifacts_session_version_desc_idx.
drop index public.session_artifacts_session_id_idx;

-- session_artifact_feedback_unique_target: the same columns. Readers of the
-- newest version fix the session and stage, so they can scan it backwards.
drop index public.session_artifact_feedback_session_stage_version_idx;

-- session_pr_epochs_workspace_id_repository_id_branch_name_key.
drop index public.session_pr_epochs_workspace_idx;

-- session_visual_proof_assets_run_id_evidence_key_key.
drop index public.session_visual_proof_assets_run_idx;

-- bot_message_images_message_position_idx, which has the same predicate.
drop index public.bot_message_images_message_idx;
