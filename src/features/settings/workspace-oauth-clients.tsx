import "server-only";

import {
  ConnectedOAuthClients,
  RegisteredOAuthClients,
} from "@/features/factory-governance/governance-oauth";
import { loadOAuthClientData } from "@/features/factory-governance/governance-oauth-data";
import { GovernanceResourcePages } from "@/features/factory-governance/governance-resource-link";
import { Section } from "@/features/settings/settings-ui";
import { WorkspaceSettingsLoadError } from "@/features/settings/workspace-settings-load-error";
import {
  isWorkspaceOperator,
  loadAuthenticatedWorkspaceContext,
} from "@/features/workspaces/authenticated-context";
import { workspaceAppConnectionsPath, workspaceOAuthClientsPath } from "@/lib/routes";

export async function WorkspaceOAuthClients({
  afterOAuthClient,
  afterOAuthGrant,
  workspaceSlug,
}: {
  afterOAuthClient?: string;
  afterOAuthGrant?: string;
  workspaceSlug: string;
}) {
  const { currentMember, supabase, workspace } =
    await loadAuthenticatedWorkspaceContext(workspaceSlug);
  if (!isWorkspaceOperator(currentMember)) return null;

  const data = await loadOAuthClientData(
    { supabase, workspaceId: workspace.id },
    { afterOAuthClient, afterOAuthGrant },
  ).catch(() => null);
  // Only this page's authorizers: a list of every member is cut off at 1,000 rows.
  const members =
    data &&
    (await supabase
      .from("workspace_members")
      .select("id, full_name, email")
      .eq("workspace_id", workspace.id)
      .in("id", [...new Set(data.connected.map((grant) => grant.consenting_member_id))]));
  if (!members || members.error) {
    return (
      <>
        <Section anchorId="oauth-clients" title="OAuth clients">
          <WorkspaceSettingsLoadError label="OAuth clients" />
        </Section>
        <Section anchorId="workspace-oauth-connections" title="Member app connections">
          <WorkspaceSettingsLoadError label="member app connections" />
        </Section>
      </>
    );
  }
  const memberOptions = (members.data ?? []).map(({ email, full_name, id }) => ({
    id,
    label: full_name?.trim() || email || "Workspace member (name unavailable)",
  }));
  const href = (key: "afterOAuthClient" | "afterOAuthGrant", value?: string) =>
    (key === "afterOAuthClient" ? workspaceOAuthClientsPath : workspaceAppConnectionsPath)(
      workspaceSlug,
      { afterOAuthClient, afterOAuthGrant, [key]: value },
    );
  return (
    <>
      <RegisteredOAuthClients
        data={data}
        paged={Boolean(afterOAuthClient)}
        workspaceId={workspace.id}
        navigation={
          <GovernanceResourcePages
            href={href("afterOAuthClient")}
            next={data.nextClient && href("afterOAuthClient", data.nextClient)}
            previous={Boolean(afterOAuthClient)}
          />
        }
      />
      <ConnectedOAuthClients
        data={data}
        memberOptions={memberOptions}
        paged={Boolean(afterOAuthGrant)}
        workspaceId={workspace.id}
        navigation={
          <GovernanceResourcePages
            href={href("afterOAuthGrant")}
            next={data.nextGrant && href("afterOAuthGrant", data.nextGrant)}
            previous={Boolean(afterOAuthGrant)}
          />
        }
      />
    </>
  );
}
