-- Migration: drop_policies_that_admit_nothing
--
-- Permissive policies are combined with OR, and a policy matters only for a
-- command the role also holds a privilege for. None of the policies below
-- admits a row that is not admitted without it, so dropping them changes no
-- result for anon, authenticated or service_role.

set lock_timeout = '5s';

-- authenticated holds only SELECT on these two tables. Pipelines and stages are
-- written by service_role and by definer functions.
drop policy pipelines_insert_manager on public.pipelines;
drop policy pipelines_update_manager on public.pipelines;
drop policy pipelines_delete_manager on public.pipelines;
drop policy pipeline_stages_insert_manager on public.pipeline_stages;
drop policy pipeline_stages_update_manager on public.pipeline_stages;
drop policy pipeline_stages_delete_manager on public.pipeline_stages;

-- authenticated holds only SELECT here too, and
-- workspace_linear_routing_select_membership already admits every active member,
-- which includes the owners and admins this policy admits.
drop policy workspace_linear_routing_manage on public.workspace_linear_routing;

-- `using (false)` next to a membership SELECT policy adds nothing to it. Members
-- hold SELECT on the non-secret columns only, and no write privilege.
drop policy workspace_daytona_sandbox_connections_service_only
  on public.workspace_daytona_sandbox_connections;
drop policy workspace_e2b_sandbox_connections_service_only
  on public.workspace_e2b_sandbox_connections;
drop policy workspace_vercel_sandbox_connections_service_only
  on public.workspace_vercel_sandbox_connections;
drop policy workspace_sandbox_settings_service_only on public.workspace_sandbox_settings;

-- `using (false)` as a table's only policy. Row level security stays enabled, and
-- without a policy it admits no row either. No browser role holds a privilege on
-- these tables.
drop policy agent_jobs_service_only on public.agent_jobs;
drop policy codex_device_auth_flows_service_only on public.codex_device_auth_flows;
drop policy session_attachments_service_only on public.session_attachments;
drop policy worker_heartbeats_select on public.worker_heartbeats;
drop policy workspace_invitations_service_only on public.workspace_invitations;
drop policy workspace_sandbox_connection_mutations_service_only
  on public.workspace_sandbox_connection_mutations;
drop policy workspace_secrets_service_only on public.workspace_secrets;
