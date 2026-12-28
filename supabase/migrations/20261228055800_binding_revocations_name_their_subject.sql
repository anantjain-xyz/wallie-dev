-- Migration: binding_revocations_name_their_subject
--
-- Revoking a credential binding audited only the binding and its version, and
-- revoking an MCP credential only the binding and its tool revision. The access
-- audit could not name the agent, and a grant's history missed the revocation.
--
-- Both revocations now record the same ids, under the same keys, as the event
-- that audited the binding's creation. Earlier events stay as recorded, because
-- audit events are append-only; readers find their ids in the creation event.
--
-- Both functions keep their signatures, results, checks, locks and grants.

set lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.revoke_factory_secret_binding(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_binding_id uuid, p_expected_version bigint)
 RETURNS factory_secret_bindings
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor_member_id uuid; binding public.factory_secret_bindings;
begin
  actor_member_id := internal.assert_factory_secret_binding_owner(p_workspace_id, p_factory_id, p_actor_user_id);
  select * into binding from public.factory_secret_bindings target
  where (target.workspace_id, target.factory_id, target.id) = (p_workspace_id, p_factory_id, p_binding_id)
  for update;
  if not found then raise exception 'The credential binding is unavailable.' using errcode = 'P0002'; end if;
  if binding.version is distinct from p_expected_version or binding.revoked_at is not null then
    raise exception 'The credential binding changed. Reload before revoking.' using errcode = 'PT409';
  end if;
  update public.factory_secret_bindings target set
    version = target.version + 1, revoked_at = clock_timestamp(), revoked_by_member_id = actor_member_id
  where target.id = binding.id returning * into binding;
  insert into public.factory_audit_events(workspace_id, factory_id, action, actor_member_id, detail)
    values (p_workspace_id, p_factory_id, 'credential_binding.revoked', actor_member_id,
      jsonb_build_object('bindingId', binding.id, 'version', binding.version,
        'servicePrincipalId', binding.service_principal_id, 'factoryAgentId', binding.factory_agent_id,
        'executionGrantId', binding.execution_grant_id, 'agentProvider', binding.agent_provider,
        'openCodeProviderId', binding.open_code_provider_id));
  return binding;
end;
$function$;

CREATE OR REPLACE FUNCTION public.revoke_factory_mcp_secret_binding(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_binding_id uuid)
 RETURNS factory_mcp_secret_bindings
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor_member_id uuid; result public.factory_mcp_secret_bindings;
begin
  perform internal.assert_checkpoint_publication_service();
  actor_member_id := internal.assert_factory_secret_binding_owner(p_workspace_id, p_factory_id, p_actor_user_id);
  select * into result from public.factory_mcp_secret_bindings
    where (workspace_id, factory_id, id) = (p_workspace_id, p_factory_id, p_binding_id);
  if not found then
    raise exception 'MCP secret binding is unavailable in this factory.' using errcode = 'P0002';
  end if;
  if result.revoked_at is not null then return result; end if;
  update public.factory_mcp_secret_bindings set revoked_by = p_actor_user_id, revoked_at = clock_timestamp()
    where id = result.id returning * into result;
  insert into public.factory_audit_events(workspace_id, factory_id, action, actor_member_id, detail)
    values (p_workspace_id, p_factory_id, 'mcp_secret_binding.revoked', actor_member_id,
      jsonb_build_object('bindingId', result.id, 'revisionId', result.tool_revision_id,
        'grantId', result.execution_grant_id, 'agentId', result.factory_agent_id));
  return result;
end;
$function$;
