-- Catalog inventory of SECURITY DEFINER functions reachable by API roles.
--
-- A definer function bypasses RLS, so each one exposed to a browser role is
-- part of the tenant-isolation boundary and must authorize the caller itself.
-- Postgres grants EXECUTE to PUBLIC by default, so a migration that forgets
-- its revoke silently widens that boundary. These assertions compare the live
-- catalog with explicit lists. When a check fails, its diagnostics list the
-- extra and missing signatures. If you added or removed a function on purpose,
-- update the matching list here in the same change, after confirming that an
-- authenticated definer checks auth.uid() and ties every workspace, factory,
-- or session argument to the caller (see docs/architecture/database-and-rls.md).
--
-- Signatures are proname(pg_get_function_identity_arguments(oid)), so
-- overloads are distinct. Functions in the public schema are unqualified;
-- others are schema-qualified. Extension-owned functions are excluded.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create temp view api_functions as
select procedure.oid,
  namespace.nspname as schema_name,
  case when namespace.nspname = 'public' then '' else namespace.nspname || '.' end
    || procedure.proname || '(' || pg_catalog.pg_get_function_identity_arguments(procedure.oid) || ')' as signature,
  procedure.prosecdef as security_definer,
  procedure.proconfig,
  procedure.proacl
from pg_catalog.pg_proc procedure
join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
where namespace.nspname in ('public', 'internal')
  and not exists (
    select 1 from pg_catalog.pg_depend dependency
    where dependency.classid = 'pg_catalog.pg_proc'::regclass
      and dependency.objid = procedure.oid
      and dependency.deptype = 'e'
  );

-- 1. Public definer RPCs that authenticated callers may execute. Each entry
-- must authorize the caller internally; service-only RPCs do not belong here.
select set_eq(
  $$select signature from api_functions
    where schema_name = 'public' and security_definer
      and has_function_privilege('authenticated', oid, 'EXECUTE')$$,
  $$values
  ('archive_bot(p_bot_id uuid)'),
  ('clear_bot_thread_summary(p_bot_id uuid)'),
  ('control_factory_flow_projection(p_workspace_id uuid, p_factory_id uuid, p_action text)'),
  ('correct_factory_memory(p_workspace_id uuid, p_factory_id uuid, p_memory_id uuid, p_body_md text, p_expected_current_revision_id uuid, p_expected_pending_revision_id uuid, p_expires_at timestamp with time zone)'),
  ('create_bot(p_workspace_id uuid, p_name text, p_instructions_md text, p_request_id uuid, p_job text, p_look text, p_color text)'),
  ('create_artifact_review_thread_once(p_request_id uuid, p_workspace_id uuid, p_session_id uuid, p_stage_id uuid, p_artifact_id uuid, p_artifact_version integer, p_anchor jsonb, p_kind text, p_body text)'),
  ('create_factory_analytics_export(p_workspace_id uuid, p_factory_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_request_id uuid, p_dimension text, p_environment text, p_compare_previous boolean)'),
  ('delete_bot_note(p_bot_id uuid, p_note_id uuid)'),
  ('dry_run_factory_automation(p_workspace_id uuid, p_factory_id uuid, p_automation_id uuid, p_revision_id uuid, p_event jsonb)'),
  ('enqueue_factory_flow_rebuild(p_workspace_id uuid, p_factory_id uuid, p_after_session_id uuid, p_limit integer)'),
  ('ensure_my_bot(p_workspace_id uuid)'),
  ('ensure_own_profile(actor_email text, actor_full_name text, actor_avatar_url text)'),
  ('erase_session_retained_content(target_workspace_id uuid, target_factory_id uuid, target_session_id uuid, expected_archived_at timestamp with time zone)'),
  ('forget_factory_memory(p_workspace_id uuid, p_factory_id uuid, p_memory_id uuid, p_expected_current_revision_id uuid, p_expected_pending_revision_id uuid)'),
  ('get_bot_usage(p_bot_id uuid)'),
  ('get_my_bot_spend(p_bot_id uuid)'),
  ('get_factory_cost_summary(p_workspace_id uuid, p_factory_id uuid, p_from timestamp with time zone, p_to timestamp with time zone)'),
  ('get_factory_deployment_tracking_status(p_workspace_id uuid, p_factory_id uuid, p_from timestamp with time zone, p_to timestamp with time zone)'),
  ('get_factory_flow_projection_health(p_workspace_id uuid, p_factory_id uuid)'),
  ('get_factory_flow_summary(p_workspace_id uuid, p_factory_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_environment text)'),
  ('get_factory_inbox(p_workspace_id uuid, p_factory_id uuid, p_before_at timestamp with time zone, p_before_artifact_id uuid, p_kind text)'),
  ('get_factory_inbox_counts(p_workspace_id uuid, p_factory_id uuid)'),
  ('get_factory_revert_summary(p_workspace_id uuid, p_factory_id uuid, p_from timestamp with time zone, p_to timestamp with time zone)'),
  ('get_factory_scorer_pause(p_workspace_id uuid, p_factory_id uuid, p_scorer_id uuid, p_before_pause_revision integer)'),
  ('get_factory_throughput_breakdown(p_workspace_id uuid, p_factory_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_dimension text)'),
  ('get_run_context_inputs(target_workspace_id uuid, target_run_id uuid, target_attempt_count integer)'),
  ('get_session_detail_page(target_workspace_slug text, target_session_number integer)'),
  ('get_session_prompt_attachments(target_workspace_slug text, target_session_number integer)'),
  ('get_session_retained_content_erasure(target_workspace_id uuid, target_session_id uuid)'),
  ('get_workspace_bot_model(p_workspace_id uuid)'),
  ('get_workspace_bot_spend(p_workspace_id uuid)'),
  ('get_workspace_bot_spend_limits(p_workspace_id uuid)'),
  ('has_factory_run_memory_proposal(p_workspace_id uuid, p_factory_id uuid, p_artifact_id uuid, p_artifact_version integer)'),
  ('list_factory_analytics_deployment_environments(p_workspace_id uuid, p_factory_id uuid)'),
  ('list_factory_automation_occurrence_history(p_workspace_id uuid, p_factory_id uuid, p_automation_id uuid, p_before_recorded_at timestamp with time zone, p_before_id uuid)'),
  ('list_factory_automations(p_workspace_id uuid, p_factory_id uuid, p_after_id uuid)'),
  ('list_factory_benchmark_axis_profiles(p_workspace_id uuid, p_factory_id uuid, p_suite_revision_id uuid)'),
  ('list_factory_context_repository_options(target_workspace_id uuid, target_factory_id uuid, target_after_grant_id uuid, target_after_repository_id uuid, target_limit integer)'),
  ('list_factory_context_source_access(target_workspace_id uuid, target_factory_id uuid, target_source_ids uuid[])'),
  ('list_factory_cost_contributions(p_workspace_id uuid, p_factory_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_basis text, p_after_run_id uuid, p_limit integer, p_merge_id uuid, p_facet text)'),
  ('list_factory_cost_merges(p_workspace_id uuid, p_factory_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_limit integer, p_cursor_at timestamp with time zone, p_cursor_merge_id uuid)'),
  ('list_factory_flow_evidence(p_workspace_id uuid, p_factory_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_metric_key text, p_environment text, p_limit integer, p_cursor_at timestamp with time zone, p_cursor_session_id uuid, p_cursor_end_at timestamp with time zone, p_facet text)'),
  ('list_factory_revert_evidence(p_workspace_id uuid, p_factory_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_status text, p_limit integer, p_cursor_at timestamp with time zone, p_cursor_merge_id uuid, p_has_verified_revert boolean)'),
  ('list_factory_run_score_results(p_workspace_id uuid, p_factory_id uuid, p_run_id uuid, p_attempt_id uuid)'),
  ('list_factory_score_cohorts(p_workspace_id uuid, p_factory_id uuid, p_scorer_id uuid, p_scorer_revision_id uuid, p_limit integer, p_before_created_at timestamp with time zone, p_before_policy_id uuid)'),
  ('list_factory_scorer_reevaluations(p_workspace_id uuid, p_factory_id uuid, p_prior_attempt_id uuid, p_before_created_at timestamp with time zone, p_before_job_id uuid)'),
  ('list_factory_setup_repositories(p_workspace_id uuid, p_factory_id uuid)'),
  ('list_factory_throughput_contributions(p_workspace_id uuid, p_factory_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_dimension text, p_bucket_key text, p_limit integer, p_cursor_at timestamp with time zone, p_cursor_merge_id uuid, p_cursor_run_id uuid, p_cursor_attempt_count integer)'),
  ('list_factory_workflow_authoring(p_workspace_id uuid, p_factory_id uuid, p_after_id uuid)'),
  ('list_factory_workflow_directory(p_workspace_id uuid, p_factory_id uuid, p_after_id uuid, p_search text)'),
  ('list_factory_workflow_intake_options(p_workspace_id uuid, p_factory_id uuid)'),
  ('list_my_bots(p_workspace_id uuid)'),
  ('list_provider_model_catalog()'),
  ('mark_bot_read(p_bot_id uuid, p_sequence integer)'),
  ('my_bot_unread(p_workspace_id uuid)'),
  ('post_bot_message(p_bot_id uuid, p_body_md text, p_request_id uuid, p_image_ids uuid[])'),
  ('preview_workspace_slug(requested_slug text)'),
  ('propose_factory_memory(p_workspace_id uuid, p_factory_id uuid, p_artifact_id uuid, p_artifact_version integer, p_title text, p_expires_at timestamp with time zone)'),
  ('read_factory_analytics_export(p_workspace_id uuid, p_factory_id uuid, p_export_id uuid)'),
  ('read_factory_automation(p_workspace_id uuid, p_factory_id uuid, p_automation_id uuid, p_selected_revision_id uuid)'),
  ('read_factory_automation_admission_control(p_workspace_id uuid, p_factory_id uuid, p_automation_id uuid)'),
  ('read_factory_automation_schedule_preview(p_workspace_id uuid, p_factory_id uuid, p_automation_id uuid, p_revision_id uuid)'),
  ('read_factory_automation_setup(p_workspace_id uuid, p_factory_id uuid)'),
  ('read_factory_evaluation_review(p_workspace_id uuid, p_factory_id uuid, p_attempt_id uuid, p_before_created_at timestamp with time zone, p_before_adjudication_id uuid, p_selected_adjudication_id uuid)'),
  ('read_factory_score_cohort(p_workspace_id uuid, p_factory_id uuid, p_policy_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_snapshot text, p_bucket_at timestamp with time zone, p_status text, p_before_run_finished_at timestamp with time zone, p_before_run_id uuid, p_limit integer)'),
  ('read_factory_scorer_calibration(p_workspace_id uuid, p_factory_id uuid, p_scorer_id uuid, p_set_id uuid, p_before_revision integer, p_before_set_at timestamp with time zone, p_before_set_id uuid, p_before_candidate_at timestamp with time zone, p_before_candidate_id uuid)'),
  ('read_factory_workflow_authoring(p_workspace_id uuid, p_factory_id uuid, p_workflow_id uuid, p_selected_draft_id uuid)'),
  ('read_factory_workflow_inspection(p_session_id uuid, p_run_id uuid, p_before jsonb, p_page_size integer)'),
  ('read_factory_workflow_join_conflict_digest(p_workspace_id uuid, p_root_session_id uuid, p_join_id uuid, p_run_id uuid)'),
  ('read_linear_issue_discovery_config(p_workspace_id uuid, p_factory_id uuid, p_resource_id uuid)'),
  ('rename_bot(p_bot_id uuid, p_name text)'),
  ('resolve_bot_card(p_bot_id uuid, p_card_message_id uuid, p_outcome text, p_result_code text, p_sent_text text)'),
  ('retry_bot_turn(p_bot_id uuid, p_turn_id uuid, p_request_id uuid)'),
  ('review_factory_memory(p_workspace_id uuid, p_factory_id uuid, p_memory_id uuid, p_decision text, p_expected_current_revision_id uuid, p_expected_pending_revision_id uuid)'),
  ('save_pipeline_merge_on_approval(p_workspace_id uuid, p_pipeline_id uuid, p_expected_revision bigint, p_merge_on_approval boolean)'),
  ('session_pr_merge_status(p_session_id uuid)'),
  ('set_bot_briefs(p_bot_id uuid, p_enabled boolean, p_expected_revision integer)'),
  ('set_bot_instructions(p_bot_id uuid, p_instructions_md text, p_expected_revision integer)'),
  ('set_bot_model(p_bot_id uuid, p_model text, p_expected_revision integer)'),
  ('set_bot_profile(p_bot_id uuid, p_name text, p_job text, p_look text, p_color text)'),
  ('set_session_pin(p_session_id uuid, p_pinned boolean)'),
  ('set_workspace_bot_model(p_workspace_id uuid, p_model text, p_expected_revision integer)'),
  ('set_workspace_bot_spend_limits(p_workspace_id uuid, p_daily_limit_usd numeric, p_daily_model_calls integer, p_expected_revision integer)'),
  ('stop_bot_turn(p_bot_id uuid, p_turn_id uuid)'),
  ('transition_artifact_review_thread_once(p_request_id uuid, p_workspace_id uuid, p_thread_id uuid, p_expected_revision integer, p_status text, p_reason text)'),
  ('unarchive_bot(p_bot_id uuid)'),
  ('write_artifact_review_comment_once(p_request_id uuid, p_workspace_id uuid, p_thread_id uuid, p_body text, p_comment_id uuid, p_expected_revision integer)')$$,
  'authenticated can execute exactly the reviewed public SECURITY DEFINER functions'
);

-- 2. Public definer RPCs that anonymous callers may execute. The reviewed
-- list is empty; if one is ever needed, replace this with set_eq and a list.
select is_empty(
  $$select signature from api_functions
    where schema_name = 'public' and security_definer
      and has_function_privilege('anon', oid, 'EXECUTE')$$,
  'anon can execute no public SECURITY DEFINER function'
);

-- 2b. Anonymous callers execute no public function at all, definer or
-- invoker. Extend with an explicit list if a public anon RPC is added.
select is_empty(
  $$select signature from api_functions
    where schema_name = 'public' and has_function_privilege('anon', oid, 'EXECUTE')$$,
  'anon can execute no public function'
);

-- 3. Every definer function pins search_path. There are no exceptions today;
-- add an explicit exception list here rather than weakening the check.
select is_empty(
  $$select signature from api_functions
    where security_definer
      and not exists (select 1 from unnest(coalesce(proconfig, '{}')) setting where setting like 'search_path=%')$$,
  'every public and internal SECURITY DEFINER function pins search_path'
);

-- 3b. Every definer's pinned search_path is empty. There are no exceptions
-- today; definers schema-qualify every reference instead.
select is_empty(
  $$select signature from api_functions
    where security_definer
      and exists (select 1 from unnest(proconfig) setting
        where setting like 'search_path=%' and setting <> 'search_path=""')$$,
  'no SECURITY DEFINER function uses a non-empty search_path'
);
select ok(
  not has_schema_privilege('anon', 'public', 'CREATE')
    and not has_schema_privilege('authenticated', 'public', 'CREATE'),
  'browser roles cannot create objects in public'
);

-- 4. Definers executable by PUBLIC or anon (a NULL ACL means the default
-- PUBLIC grant). The reviewed list is empty: the last legacy internal helpers
-- lost their PUBLIC grant in migration 20261220151700_security_followups_three. New
-- definers must revoke from PUBLIC; if one ever needs PUBLIC, replace this with
-- set_eq and a list.
select is_empty(
  $$select signature from api_functions
    where security_definer and (
      proacl is null
      or exists (select 1 from aclexplode(proacl) grant_entry
        where grant_entry.grantee = 0 and grant_entry.privilege_type = 'EXECUTE')
      or has_function_privilege('anon', oid, 'EXECUTE')
    )$$,
  'no public or internal SECURITY DEFINER function is executable by PUBLIC or anon'
);
select ok(not has_schema_privilege('anon', 'internal', 'USAGE'), 'anon has no USAGE on schema internal');

select * from finish();
rollback;
