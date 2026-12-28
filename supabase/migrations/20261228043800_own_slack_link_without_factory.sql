-- Migration: own_slack_link_without_factory
--
-- A member's Slack link belongs to the member and the workspace, but Settings
-- could only read it through `read_slack_connector_setup`, which needs an
-- active factory the member can use. A member who lost their last factory, or
-- whose factories were all archived, could neither see nor remove the link.
--
-- These two functions take the caller from `auth.uid()` and need no factory.
-- Installing Slack and starting a new link still go through a factory.

set lock_timeout = '5s';

-- The caller's own active Slack links in one workspace, including links to a
-- disconnected installation. Active human members only (42501).
create function public.list_own_slack_links(p_workspace_id uuid)
returns table(link_id uuid, slack_user_id text, installation_id uuid, team_id text, team_name text)
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  own_member_id uuid := internal.current_workspace_member_id(p_workspace_id);
begin
  if own_member_id is null then
    raise exception 'Active human membership required.' using errcode = '42501';
  end if;
  return query
    select link.id, link.external_actor_id, link.installation_id, link.external_tenant_id,
      coalesce(credential.team_name, link.external_tenant_id)
    from internal.connector_actor_links link
    left join internal.slack_connector_credentials credential on credential.installation_id = link.installation_id
    where link.workspace_id = p_workspace_id and link.member_id = own_member_id
      and link.provider = 'slack' and link.actor_kind = 'human' and link.revoked_at is null
    order by link.external_tenant_id;
end;
$$;

revoke all on function public.list_own_slack_links(uuid) from public, anon, authenticated, service_role;
grant execute on function public.list_own_slack_links(uuid) to authenticated;

-- Revokes one of the caller's own Slack links. Any other link, including one a
-- workspace admin may revoke elsewhere, is P0002. False when it was already
-- revoked. `revoke_connector_actor_link` rechecks membership under lock and
-- refuses a workspace that is being deleted (P0010).
create function public.revoke_own_slack_link(p_workspace_id uuid, p_link_id uuid)
returns boolean
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  own_member_id uuid := internal.current_workspace_member_id(p_workspace_id);
begin
  if own_member_id is null then
    raise exception 'Active human membership required.' using errcode = '42501';
  end if;
  perform 1 from internal.connector_actor_links link
  where (link.workspace_id, link.id) = (p_workspace_id, p_link_id) and link.member_id = own_member_id
    and link.provider = 'slack' and link.actor_kind = 'human';
  if not found then
    raise exception 'Slack link is unavailable.' using errcode = 'P0002';
  end if;
  return public.revoke_connector_actor_link(p_workspace_id, auth.uid(), p_link_id);
end;
$$;

revoke all on function public.revoke_own_slack_link(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_own_slack_link(uuid, uuid) to authenticated;
