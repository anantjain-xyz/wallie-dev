-- Catalog-wide schema invariants for the `public` and `internal` schemas.
--
-- Each rule below holds for every table, column, policy, or function in those
-- schemas, not just the ones a feature test happens to touch, so a new object
-- that skips RLS, tenant scoping, a pinned search_path, or a membership check
-- fails here even when `supabase db reset` and review pass.
--
-- Where today's schema does not meet a rule, the current exceptions are listed
-- in a temp table with a reason. Each check compares the live catalog with that
-- list using set_eq, so it fails on a new exception and also on a listed one
-- that no longer exists. When a check fails:
--   * a new object is missing from the list: fix the object; add it to the list
--     only after review, with a reason;
--   * a listed object is missing from the catalog: it was fixed, renamed, or
--     dropped; remove (or rename) its entry.
-- set_eq diagnostics name the extra and missing rows.
--
-- Function signatures are `oid::regprocedure::text` rendered with
-- search_path = pg_catalog, so names and types are schema-qualified. Objects
-- owned by extensions are excluded. The checks read only the catalog.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.signature(procedure regprocedure) returns text
  language sql stable set search_path = pg_catalog
  as $$ select procedure::text $$;

create temp view app_tables as
select relation.oid,
  namespace.nspname as schema_name,
  relation.relname as table_name,
  namespace.nspname || '.' || relation.relname as qualified_name,
  relation.relrowsecurity
from pg_catalog.pg_class relation
join pg_catalog.pg_namespace namespace on namespace.oid = relation.relnamespace
where namespace.nspname in ('public', 'internal')
  and relation.relkind in ('r', 'p')
  and not exists (
    select 1 from pg_catalog.pg_depend dependency
    where dependency.classid = 'pg_catalog.pg_class'::regclass
      and dependency.objid = relation.oid
      and dependency.deptype = 'e'
  );

create temp view app_functions as
select procedure.oid,
  namespace.nspname as schema_name,
  pg_temp.signature(procedure.oid::regprocedure) as signature,
  procedure.prosecdef,
  procedure.proconfig
from pg_catalog.pg_proc procedure
join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
where namespace.nspname in ('public', 'internal')
  and not exists (
    select 1 from pg_catalog.pg_depend dependency
    where dependency.classid = 'pg_catalog.pg_proc'::regclass
      and dependency.objid = procedure.oid
      and dependency.deptype = 'e'
  );

-- ===========================================================================
-- 1. Row level security is enabled on every table.
-- ===========================================================================
-- No exceptions today. Add none: a service-only table still enables RLS and
-- simply has no policy for browser roles.
select is_empty(
  $$select qualified_name from app_tables where not relrowsecurity$$,
  'every public and internal table has row level security enabled'
);

-- ===========================================================================
-- 2. Every public table is tenant scoped by a workspace_id column.
-- ===========================================================================
-- Tables without one, each with the reason it is still isolated. Child tables
-- reach their workspace through a foreign key; prefer adding workspace_id to a
-- new table over adding it here.
create temp table tenant_scope_exemptions(table_name text primary key, reason text not null);
insert into tenant_scope_exemptions values
  ('workspaces', 'the tenant root; RLS scopes it by id to the caller''s memberships'),
  ('profiles', 'one row per auth user; policies scope it to auth.uid()'),
  ('user_claude_code_credentials', 'personal credential keyed by user_id; policies scope it to auth.uid()'),
  ('user_codex_credentials', 'personal credential keyed by user_id; policies scope it to auth.uid()'),
  ('user_cursor_credentials', 'personal credential keyed by user_id; policies scope it to auth.uid()'),
  ('user_opencode_credentials', 'personal credential keyed by user_id; policies scope it to auth.uid()'),
  ('user_opencode_provider_credentials', 'personal credential keyed by user_id; policies scope it to auth.uid()'),
  ('worker_heartbeats', 'deployment-wide worker liveness, not tenant data; browser roles are denied'),
  ('worker_auth_dispatches', 'service-only child of cursor_auth_flows (flow_id); no browser grant. '
    'Cannot carry a NOT NULL workspace_id: cursor_auth_flows.workspace_id is nullable because a '
    'personal auth flow can precede workspace creation');

select set_eq(
  $$select table_name::text from app_tables
    where schema_name = 'public'
      and not exists (
        select 1 from pg_catalog.pg_attribute attribute
        where attribute.attrelid = app_tables.oid
          and attribute.attname = 'workspace_id'
          and attribute.attnum > 0
          and not attribute.attisdropped
      )$$,
  $$select table_name from tenant_scope_exemptions$$,
  'every public table has workspace_id or a reviewed tenant-scope exemption'
);

-- ===========================================================================
-- 3. Every SECURITY DEFINER function pins an empty search_path.
-- ===========================================================================
-- No exceptions today. Add none: a definer uses search_path = '' and
-- schema-qualifies every reference.
select is_empty(
  $$select signature from app_functions
    where prosecdef and not ('search_path=""' = any(coalesce(proconfig, '{}'::text[])))$$,
  'every public and internal SECURITY DEFINER function sets search_path to an empty string'
);

-- ===========================================================================
-- 4. The public functions browser roles can execute match a reviewed snapshot.
-- ===========================================================================
-- PostgREST exposes the public schema, so every entry here is callable over
-- the API by any signed-in user. An entry marked [invoker] runs under the
-- caller's RLS. Every other entry is a SECURITY DEFINER function, which bypasses
-- RLS, so it must check auth.uid() and tie every workspace, factory or session
-- argument to the caller (see docs/architecture/database-and-rls.md). When this
-- fails, review the new, removed or changed RPC and update the list in the same
-- change. A service-only RPC does not belong here.
select set_eq(
  $$select signature || case when prosecdef then '' else ' [invoker]' end from app_functions
    where schema_name = 'public' and has_function_privilege('authenticated', oid, 'EXECUTE')$$,
  $$values
  ('public.archive_bot(uuid)'),
  ('public.clear_bot_thread_summary(uuid)'),
  ('public.control_factory_flow_projection(uuid,uuid,text)'),
  ('public.correct_factory_memory(uuid,uuid,uuid,text,uuid,uuid,timestamp with time zone)'),
  ('public.create_bot(uuid,text,text,uuid,text,text,text)'),
  ('public.create_artifact_review_thread_once(uuid,uuid,uuid,uuid,uuid,integer,jsonb,text,text)'),
  ('public.create_factory_analytics_export(uuid,uuid,timestamp with time zone,timestamp with time zone,uuid,text,text,boolean)'),
  ('public.delete_bot_note(uuid,uuid)'),
  ('public.dry_run_factory_automation(uuid,uuid,uuid,uuid,jsonb)'),
  ('public.enqueue_factory_flow_rebuild(uuid,uuid,uuid,integer)'),
  ('public.ensure_my_bot(uuid)'),
  ('public.ensure_own_profile(text,text,text)'),
  ('public.erase_session_retained_content(uuid,uuid,uuid,timestamp with time zone)'),
  ('public.forget_factory_memory(uuid,uuid,uuid,uuid,uuid)'),
  ('public.get_bot_usage(uuid)'),
  ('public.get_my_bot_spend(uuid)'),
  ('public.get_factory_cost_summary(uuid,uuid,timestamp with time zone,timestamp with time zone)'),
  ('public.get_factory_deployment_tracking_status(uuid,uuid,timestamp with time zone,timestamp with time zone)'),
  ('public.get_factory_diagnosis(uuid,uuid,uuid) [invoker]'),
  ('public.get_factory_failure_cohort(uuid,uuid,uuid,integer,uuid,uuid,text,date,uuid) [invoker]'),
  ('public.get_factory_flow_projection_health(uuid,uuid)'),
  ('public.get_factory_flow_summary(uuid,uuid,timestamp with time zone,timestamp with time zone,text)'),
  ('public.get_factory_improvement_proposal_revision(uuid,uuid,uuid,uuid) [invoker]'),
  ('public.get_factory_inbox(uuid,uuid,timestamp with time zone,uuid,text)'),
  ('public.get_factory_inbox_counts(uuid,uuid)'),
  ('public.get_factory_revert_summary(uuid,uuid,timestamp with time zone,timestamp with time zone)'),
  ('public.get_factory_routing_canary_alert(uuid,uuid,uuid,uuid) [invoker]'),
  ('public.get_factory_routing_canary_report(uuid,uuid,uuid,timestamp with time zone,timestamp with time zone) [invoker]'),
  ('public.get_factory_routing_qualification_status(uuid,uuid,bigint,uuid) [invoker]'),
  ('public.get_factory_scorer_pause(uuid,uuid,uuid,integer)'),
  ('public.get_factory_throughput_breakdown(uuid,uuid,timestamp with time zone,timestamp with time zone,text)'),
  ('public.get_filtered_pipeline_dashboard_page(uuid,uuid,uuid,integer,uuid[],uuid,text,text) [invoker]'),
  ('public.get_run_context_inputs(uuid,uuid,integer)'),
  ('public.get_run_execution_profile(uuid,uuid,integer) [invoker]'),
  ('public.get_run_mcp_manifest(uuid,uuid,integer) [invoker]'),
  ('public.get_run_routed_configuration(uuid,uuid,integer) [invoker]'),
  ('public.get_run_routing_decision(uuid,uuid,integer) [invoker]'),
  ('public.get_run_skill_revisions(uuid,uuid,integer) [invoker]'),
  ('public.get_session_detail_page(text,integer)'),
  ('public.get_session_git_continuity_state(uuid) [invoker]'),
  ('public.get_session_list_page(text,text,text,text,integer,timestamp with time zone,uuid,text,integer,uuid,text) [invoker]'),
  ('public.get_session_prompt_attachments(text,integer)'),
  ('public.get_session_retained_content_erasure(uuid,uuid)'),
  ('public.get_workspace_bot_model(uuid)'),
  ('public.get_workspace_bot_spend(uuid)'),
  ('public.get_workspace_bot_spend_limits(uuid)'),
  ('public.get_workspace_usage(uuid) [invoker]'),
  ('public.has_factory_run_memory_proposal(uuid,uuid,uuid,integer)'),
  ('public.list_artifact_review_comments(uuid,uuid,integer,timestamp with time zone,uuid) [invoker]'),
  ('public.list_artifact_review_events(uuid,uuid,integer,timestamp with time zone,uuid) [invoker]'),
  ('public.list_artifact_review_threads(uuid,uuid,integer,timestamp with time zone,uuid) [invoker]'),
  ('public.list_factory_analytics_deployment_environments(uuid,uuid)'),
  ('public.list_factory_automation_occurrence_history(uuid,uuid,uuid,timestamp with time zone,uuid)'),
  ('public.list_factory_automations(uuid,uuid,uuid)'),
  ('public.list_factory_benchmark_axis_profiles(uuid,uuid,uuid)'),
  ('public.list_factory_benchmark_suites(uuid,uuid,text,text,uuid) [invoker]'),
  ('public.list_factory_context_repository_options(uuid,uuid,uuid,uuid,integer)'),
  ('public.list_factory_context_source_access(uuid,uuid,uuid[])'),
  ('public.list_factory_cost_contributions(uuid,uuid,timestamp with time zone,timestamp with time zone,text,uuid,integer,uuid,text)'),
  ('public.list_factory_cost_merges(uuid,uuid,timestamp with time zone,timestamp with time zone,integer,timestamp with time zone,uuid)'),
  ('public.list_factory_failure_cohorts(uuid,uuid,integer,uuid,text,uuid,text) [invoker]'),
  ('public.list_factory_flow_evidence(uuid,uuid,timestamp with time zone,timestamp with time zone,text,text,integer,timestamp with time zone,uuid,timestamp with time zone,text)'),
  ('public.list_factory_improvement_workbench(uuid,uuid,integer,uuid,uuid,text) [invoker]'),
  ('public.list_factory_revert_evidence(uuid,uuid,timestamp with time zone,timestamp with time zone,text,integer,timestamp with time zone,uuid,boolean)'),
  ('public.list_factory_run_score_results(uuid,uuid,uuid,uuid)'),
  ('public.list_factory_score_cohorts(uuid,uuid,uuid,uuid,integer,timestamp with time zone,uuid)'),
  ('public.list_factory_scorer_reevaluations(uuid,uuid,uuid,timestamp with time zone,uuid)'),
  ('public.list_factory_setup_repositories(uuid,uuid)'),
  ('public.list_factory_throughput_contributions(uuid,uuid,timestamp with time zone,timestamp with time zone,text,text,integer,timestamp with time zone,uuid,uuid,integer)'),
  ('public.list_factory_workflow_authoring(uuid,uuid,uuid)'),
  ('public.list_factory_workflow_directory(uuid,uuid,uuid,text)'),
  ('public.list_factory_workflow_intake_options(uuid,uuid)'),
  ('public.list_my_bots(uuid)'),
  ('public.list_provider_model_catalog()'),
  ('public.list_run_artifacts(uuid,uuid,text,uuid,text,uuid,integer) [invoker]'),
  ('public.list_sidebar_sessions(uuid,integer,timestamp with time zone,uuid) [invoker]'),
  ('public.list_workspace_run_catalog(uuid,timestamp with time zone,uuid,uuid,public.agent_run_status,text,uuid,uuid,integer,uuid,uuid,uuid) [invoker]'),
  ('public.mark_bot_read(uuid,integer)'),
  ('public.my_bot_unread(uuid)'),
  ('public.post_bot_message(uuid,text,uuid,uuid[])'),
  ('public.preview_workspace_slug(text)'),
  ('public.propose_factory_memory(uuid,uuid,uuid,integer,text,timestamp with time zone)'),
  ('public.read_factory_analytics_export(uuid,uuid,uuid)'),
  ('public.read_factory_automation(uuid,uuid,uuid,uuid)'),
  ('public.read_factory_automation_admission_control(uuid,uuid,uuid)'),
  ('public.read_factory_automation_schedule_preview(uuid,uuid,uuid,uuid)'),
  ('public.read_factory_automation_setup(uuid,uuid)'),
  ('public.read_factory_credential_ownership(uuid,uuid,uuid,uuid,integer) [invoker]'),
  ('public.read_factory_evaluation_review(uuid,uuid,uuid,timestamp with time zone,uuid,uuid)'),
  ('public.read_factory_improvement_workbench(uuid,uuid,uuid,uuid,integer) [invoker]'),
  ('public.read_factory_score_cohort(uuid,uuid,uuid,timestamp with time zone,timestamp with time zone,text,timestamp with time zone,text,timestamp with time zone,uuid,integer)'),
  ('public.read_factory_scorer_calibration(uuid,uuid,uuid,uuid,integer,timestamp with time zone,uuid,timestamp with time zone,uuid)'),
  ('public.read_factory_workflow_authoring(uuid,uuid,uuid,uuid)'),
  ('public.read_factory_workflow_inspection(uuid,uuid,jsonb,integer)'),
  ('public.read_factory_workflow_join_conflict_digest(uuid,uuid,uuid,uuid)'),
  ('public.read_linear_issue_discovery_config(uuid,uuid,uuid)'),
  ('public.rename_bot(uuid,text)'),
  ('public.resolve_bot_card(uuid,uuid,text,text,text)'),
  ('public.retry_bot_turn(uuid,uuid,uuid)'),
  ('public.review_factory_failure_cohort(uuid,uuid,uuid,integer,uuid,text,text,uuid[],text) [invoker]'),
  ('public.review_factory_memory(uuid,uuid,uuid,text,uuid,uuid)'),
  ('public.save_pipeline_merge_on_approval(uuid,uuid,bigint,boolean)'),
  ('public.save_workspace_repository_profile(uuid,uuid,text,text[],text[],text,text,text,text[],text,text,jsonb) [invoker]'),
  ('public.session_pr_merge_status(uuid)'),
  ('public.set_bot_briefs(uuid,boolean,integer)'),
  ('public.set_bot_instructions(uuid,text,integer)'),
  ('public.set_bot_model(uuid,text,integer)'),
  ('public.set_bot_profile(uuid,text,text,text,text)'),
  ('public.set_session_pin(uuid,boolean)'),
  ('public.set_workspace_bot_model(uuid,text,integer)'),
  ('public.set_workspace_bot_spend_limits(uuid,numeric,integer,integer)'),
  ('public.stop_bot_turn(uuid,uuid)'),
  ('public.transition_artifact_review_thread_once(uuid,uuid,uuid,integer,text,text)'),
  ('public.unarchive_bot(uuid)'),
  ('public.write_artifact_review_comment_once(uuid,uuid,uuid,text,uuid,integer)')$$,
  'authenticated can execute exactly the reviewed public functions'
);

-- The anon snapshot is empty. If an anonymous RPC is ever needed, replace this
-- with set_eq and a list.
select is_empty(
  $$select signature from app_functions
    where schema_name = 'public' and has_function_privilege('anon', oid, 'EXECUTE')$$,
  'anon can execute no public function'
);
select ok(
  not has_schema_privilege('anon', 'public', 'CREATE')
    and not has_schema_privilege('authenticated', 'public', 'CREATE'),
  'browser roles cannot create objects in public'
);
select ok(not has_schema_privilege('anon', 'internal', 'USAGE'), 'anon has no USAGE on schema internal');

-- ===========================================================================
-- 5. Browser roles cannot read secret material.
-- ===========================================================================
-- A text-like column whose name marks ciphertext, a secret, a token, a key, a
-- password, or a nonce must not be readable by authenticated or anon, through
-- a table grant or a column grant, on a table, view, or materialized view.
-- Identifier, count, and timestamp columns (token_id, input_tokens,
-- *_expires_at) are other types and are not matched. Readable columns that
-- match the pattern but hold no secret are listed with a reason.
create temp table readable_secret_like_columns(column_name text primary key, reason text not null);
insert into readable_secret_like_columns values
  ('public.agent_runs.token_provenance', 'label saying how token usage was measured, not a token'),
  ('public.workspace_daytona_sandbox_connections.api_key_preview', 'masked preview shown in Settings; the key is encrypted_api_key'),
  ('public.workspace_e2b_sandbox_connections.api_key_preview', 'masked preview shown in Settings; the key is encrypted_api_key'),
  ('public.workspace_vercel_sandbox_connections.token_preview', 'masked preview shown in Settings; the token is encrypted_token');

create temp view secret_like_columns as
select relation.oid as table_oid,
  attribute.attnum,
  namespace.nspname || '.' || relation.relname || '.' || attribute.attname as column_name
from pg_catalog.pg_attribute attribute
join pg_catalog.pg_class relation on relation.oid = attribute.attrelid
join pg_catalog.pg_namespace namespace on namespace.oid = relation.relnamespace
where namespace.nspname in ('public', 'internal')
  and relation.relkind in ('r', 'p', 'v', 'm', 'f')
  and attribute.attnum > 0
  and not attribute.attisdropped
  and attribute.attname ~ '(cipher|encrypt|secret|token|password|passphrase|api_?key|private_key|code_verifier|nonce)'
  and attribute.atttypid in ('text'::regtype, 'character varying'::regtype, 'character'::regtype,
    'bytea'::regtype, 'json'::regtype, 'jsonb'::regtype);

select ok((select count(*) from secret_like_columns where column_name ~ '\.encrypted_') >= 10,
  'the secret column pattern still matches the encrypted credential columns');

select set_eq(
  $$select column_name from secret_like_columns
    where has_column_privilege('authenticated', table_oid, attnum, 'SELECT')
      or has_column_privilege('anon', table_oid, attnum, 'SELECT')$$,
  $$select column_name from readable_secret_like_columns$$,
  'authenticated and anon can read no ciphertext, secret, or token column'
);

-- ===========================================================================
-- 6. Every policy that applies to authenticated checks workspace membership.
-- ===========================================================================
-- A policy applies to authenticated when its roles include authenticated or
-- PUBLIC. It must either deny outright (USING and WITH CHECK each false or
-- absent) or depend on one of the membership helpers below; the dependency is
-- read from pg_depend, so it does not rely on how the expression deparses.
create temp table membership_helpers(signature text primary key);
insert into membership_helpers values
  ('internal.current_user_workspace_ids()'),
  ('internal.current_user_factory_ids()'),
  ('internal.can_manage_workspace(uuid)'),
  ('internal.can_access_factory(uuid,uuid)'),
  ('internal.can_manage_factory(uuid,uuid)'),
  ('internal.can_access_session(uuid)'),
  ('internal.can_access_agent_run(uuid)'),
  ('internal.can_read_agent_run_events(uuid,uuid)'),
  ('internal.can_read_factory_oauth_client(uuid,uuid)'),
  -- The bot's owner only: an active human member whose row is bots.owner_member_id.
  ('internal.can_access_bot(uuid)');

select set_eq(
  $$select pg_temp.signature(to_regprocedure(signature)) from membership_helpers$$,
  $$select signature from membership_helpers$$,
  'every membership helper exists with its listed signature'
);

-- Policies that scope rows another way, each with the reason it is safe.
create temp table policy_membership_exemptions(policy_name text primary key, reason text not null);
insert into policy_membership_exemptions values
  ('public.profiles.profiles_insert_self', 'own row only: id = auth.uid()'),
  ('public.profiles.profiles_select_self', 'own row only: id = auth.uid()'),
  ('public.profiles.profiles_update_self', 'own row only: id = auth.uid()'),
  ('public.user_claude_code_credentials.user_claude_code_credentials_delete_self', 'own row only: user_id = auth.uid()'),
  ('public.user_claude_code_credentials.user_claude_code_credentials_select_self', 'own row only: user_id = auth.uid()'),
  ('public.user_codex_credentials.user_codex_credentials_delete_self', 'own row only: user_id = auth.uid()'),
  ('public.user_codex_credentials.user_codex_credentials_select_self', 'own row only: user_id = auth.uid()'),
  ('public.user_cursor_credentials.user_cursor_credentials_delete_self', 'own row only: user_id = auth.uid()'),
  ('public.user_cursor_credentials.user_cursor_credentials_select_self', 'own row only: user_id = auth.uid()'),
  ('public.user_opencode_credentials.user_opencode_credentials_delete_self', 'own row only: user_id = auth.uid()'),
  ('public.user_opencode_credentials.user_opencode_credentials_select_self', 'own row only: user_id = auth.uid()'),
  ('public.user_opencode_provider_credentials.user_opencode_provider_credentials_delete_self', 'own row only: user_id = auth.uid()'),
  ('public.user_opencode_provider_credentials.user_opencode_provider_credentials_select_self', 'own row only: user_id = auth.uid()');

select set_eq(
  $$select namespace.nspname || '.' || relation.relname || '.' || policy.polname
    from pg_catalog.pg_policy policy
    join pg_catalog.pg_class relation on relation.oid = policy.polrelid
    join pg_catalog.pg_namespace namespace on namespace.oid = relation.relnamespace
    where namespace.nspname in ('public', 'internal')
      and (policy.polroles @> array[0::oid]
        or policy.polroles @> array['authenticated'::regrole::oid])
      -- A policy denies only when every expression that applies to its
      -- command is present and literally false. An omitted expression is not
      -- a denial: with no USING clause the policy admits every row, and an
      -- UPDATE or ALL policy without WITH CHECK reuses its USING clause.
      and not coalesce(
        case policy.polcmd
          when 'r' then pg_catalog.pg_get_expr(policy.polqual, policy.polrelid) = 'false'
          when 'd' then pg_catalog.pg_get_expr(policy.polqual, policy.polrelid) = 'false'
          when 'a' then pg_catalog.pg_get_expr(policy.polwithcheck, policy.polrelid) = 'false'
          else pg_catalog.pg_get_expr(policy.polqual, policy.polrelid) = 'false'
            and coalesce(pg_catalog.pg_get_expr(policy.polwithcheck, policy.polrelid),
              pg_catalog.pg_get_expr(policy.polqual, policy.polrelid)) = 'false'
        end,
        false
      )
      and not exists (
        select 1 from pg_catalog.pg_depend dependency
        join membership_helpers helper on to_regprocedure(helper.signature) = dependency.refobjid
        where dependency.classid = 'pg_catalog.pg_policy'::regclass
          and dependency.objid = policy.oid
          and dependency.refclassid = 'pg_catalog.pg_proc'::regclass
      )$$,
  $$select policy_name from policy_membership_exemptions$$,
  'every policy that applies to authenticated denies or depends on a membership helper'
);

select * from finish();
rollback;
