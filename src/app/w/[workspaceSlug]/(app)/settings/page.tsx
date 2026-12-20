import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";

import { ArchivedBotsPanel } from "@/features/bots/bot-list-archived-lazy";
import { LeaveWorkspaceSection } from "@/features/settings/leave-workspace-section";
import { PersonalOAuthConnections } from "@/features/settings/personal-oauth-connections";
import { PersonalProviderAccess } from "@/features/settings/personal-provider-access";
import { PersonalSlackAccount } from "@/features/settings/personal-slack-account";
import { loadSettingsPageData } from "@/features/settings/data";
import { legacySettingsQueryHome } from "@/features/settings/settings-section-homes";
import { SettingsSections } from "@/features/settings/settings-server-shell";
import { Section } from "@/features/settings/settings-ui";
import { workspaceConnectorsPath } from "@/lib/routes";

type SettingsSearchParams = Record<string, string | string[] | undefined>;

type SettingsPageProps = {
  params: Promise<{
    workspaceSlug: string;
  }>;
  searchParams: Promise<SettingsSearchParams>;
};

function single(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function searchParamsOf(query: SettingsSearchParams) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
      params.append(key, item);
    }
  }
  return params;
}

/**
 * Settings: the signed-in member's own profile, provider access, archived bots, Slack account, connected apps,
 * and leaving the workspace. Old Settings URLs for sections that moved to the Workspace area or under Factory are
 * forwarded by `settings-section-homes.ts`: here when the query alone decides it, otherwise
 * by the outline rail once the hash is known.
 */
export default async function SettingsPage({ params, searchParams }: SettingsPageProps) {
  const { workspaceSlug } = await params;
  const resolvedSearchParams = await searchParams;
  const query = searchParamsOf(resolvedSearchParams);
  const legacyHref = legacySettingsQueryHome(workspaceSlug, query);
  // A factory connector return carries no hash worth keeping, so it moves on the server.
  if (legacyHref?.startsWith(workspaceConnectorsPath(workspaceSlug))) redirect(legacyHref);
  if (legacyHref) {
    // The rail forwards on the client, where the old `#anchor` can pick the exact section.
    return (
      <p className="type-body text-muted" role="status">
        This part of Settings moved.{" "}
        <Link className="text-accent underline underline-offset-2" href={legacyHref}>
          Continue to its new page
        </Link>
        .
      </p>
    );
  }

  const data = await loadSettingsPageData(workspaceSlug, "personal");
  const initialData = await data.initialData;
  const slackResult = single(resolvedSearchParams.slackResult);
  const codexStatus = single(resolvedSearchParams.codex_connect);

  return (
    <SettingsSections
      archivedBots={
        <Section
          anchorId="archived-bots"
          tagline="Archived bots keep their conversation and usage. Open one to read it, or unarchive it to talk to it again."
          title="Archived bots"
        >
          <ArchivedBotsPanel workspaceSlug={workspaceSlug} />
        </Section>
      }
      leaveWorkspace={
        <LeaveWorkspaceSection
          isOwner={initialData.currentMember.role === "owner"}
          workspaceId={initialData.workspace.id}
          workspaceName={initialData.workspace.name}
          workspaceSlug={workspaceSlug}
        />
      }
      personalConnections={
        <PersonalOAuthConnections
          afterOAuthGrant={z.string().uuid().safeParse(resolvedSearchParams.afterOAuthGrant).data}
          history={single(resolvedSearchParams.oauthView) === "history"}
          workspaceSlug={workspaceSlug}
        />
      }
      personalProviderAccess={
        data.personalProviderContext ? (
          <PersonalProviderAccess
            canManageWorkspace={initialData.canManage}
            codexStatus={codexStatus}
            context={data.personalProviderContext}
            requestedProvider={single(resolvedSearchParams.provider)}
            workspaceId={initialData.workspace.id}
            workspaceSlug={workspaceSlug}
          />
        ) : undefined
      }
      personalSlack={
        <PersonalSlackAccount
          slackResult={slackResult}
          workspaceId={initialData.workspace.id}
          workspaceSlug={workspaceSlug}
        />
      }
      workspaceProfile={data.workspaceProfile}
    />
  );
}
