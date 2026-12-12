import { redirect } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { forwardedFactoryManagementHref } from "@/features/factories/factory-management-links";
import { loadWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { AutomationPreviewLink } from "@/features/settings/automation-preview-link";
import { ConnectorSettingsSection } from "@/features/settings/connector-settings/section";
import { LinearStageRoutingSection } from "@/features/settings/linear-stage-routing-panel";
import { PersonalOAuthConnections } from "@/features/settings/personal-oauth-connections";
import { PersonalProviderAccess } from "@/features/settings/personal-provider-access";
import { loadSettingsPageData } from "@/features/settings/data";
import { RunHistorySection } from "@/features/settings/run-history-section";
import { resolveSettingsCategory } from "@/features/settings/settings-categories";
import {
  SettingsCategorySections,
  SettingsSectionFallback,
} from "@/features/settings/settings-server-shell";
import { WorkspaceFactoriesSection } from "@/features/settings/workspace-factories-section";
import { WorkspaceOAuthClients } from "@/features/settings/workspace-oauth-clients";

type SettingsPageProps = {
  params: Promise<{
    workspaceSlug: string;
  }>;
  searchParams: Promise<{
    github?: string;
    codex_connect?: string;
    category?: string | string[];
    factory?: string | string[];
    manageFactory?: string | string[];
    afterOAuthClient?: string | string[];
    afterOAuthGrant?: string | string[];
    oauthView?: string | string[];
    provider?: string;
  }>;
};

export default async function SettingsPage({ params, searchParams }: SettingsPageProps) {
  const { workspaceSlug } = await params;
  const resolvedSearchParams = await searchParams;
  const requestedManagement = z
    .string()
    .uuid()
    .safeParse(resolvedSearchParams.manageFactory)
    .data?.toLowerCase();
  if (requestedManagement) {
    // An active factory's members, name, slug and archive moved to its Access page. Old
    // `?manageFactory=` links (bookmarks, the former Access "Factory members" button) follow it.
    // Archived factories keep their restore panel here, and an unmanageable factory keeps the
    // "unavailable" notice.
    const forward = forwardedFactoryManagementHref(
      workspaceSlug,
      await loadWorkspaceFactoryOptions(workspaceSlug).catch(() => []),
      requestedManagement,
    );
    if (forward) redirect(forward);
  }
  // The layout's frame resolves the same category from the URL on the client.
  const category = resolveSettingsCategory(resolvedSearchParams);
  const data = await loadSettingsPageData(workspaceSlug, category);
  const afterOAuthGrant = z.string().uuid().safeParse(resolvedSearchParams.afterOAuthGrant).data;
  const initialData = await data.initialData;

  return (
    <SettingsCategorySections
      category={category}
      connectorSettings={
        category === "integrations" ? (
          <Suspense
            fallback={
              <SettingsSectionFallback
                anchors={["connector-resources"]}
                label="connector resources"
              />
            }
          >
            <ConnectorSettingsSection
              footer={
                <Suspense fallback={null}>
                  <AutomationPreviewLink workspaceSlug={workspaceSlug} />
                </Suspense>
              }
              requestedFactory={resolvedSearchParams.factory}
              workspaceId={initialData.workspace.id}
              workspaceSlug={workspaceSlug}
            />
          </Suspense>
        ) : undefined
      }
      defaultFactory={
        category === "integrations"
          ? loadWorkspaceFactoryOptions(workspaceSlug)
              .then((factories) =>
                factories.find(({ isDefault, status }) => isDefault && status === "active"),
              )
              .catch(() => undefined)
          : undefined
      }
      initialData={initialData}
      linearStageRouting={
        category === "integrations" ? (
          <Suspense fallback={null}>
            <LinearStageRoutingSection
              requestedFactory={resolvedSearchParams.factory}
              workspaceId={initialData.workspace.id}
              workspaceSlug={workspaceSlug}
            />
          </Suspense>
        ) : undefined
      }
      personalConnections={
        category === "personal" ? (
          <PersonalOAuthConnections
            afterOAuthGrant={afterOAuthGrant}
            history={resolvedSearchParams.oauthView === "history"}
            workspaceSlug={workspaceSlug}
          />
        ) : undefined
      }
      personalProviderAccess={
        data.personalProviderContext ? (
          <PersonalProviderAccess
            canManageWorkspace={initialData.canManage}
            codexStatus={resolvedSearchParams.codex_connect}
            context={data.personalProviderContext}
            requestedProvider={resolvedSearchParams.provider}
            workspaceId={initialData.workspace.id}
            workspaceSlug={workspaceSlug}
          />
        ) : undefined
      }
      runHistory={
        category === "advanced" && initialData.canManage ? (
          <Suspense
            fallback={
              <SettingsSectionFallback anchors={["run-history"]} label="retention and exports" />
            }
          >
            <RunHistorySection
              requestedFactory={resolvedSearchParams.factory}
              workspaceId={initialData.workspace.id}
              workspaceSlug={workspaceSlug}
            />
          </Suspense>
        ) : undefined
      }
      searchState={{
        githubStatus: resolvedSearchParams.github ?? null,
      }}
      setupData={data.setupData}
      usage={data.usage}
      workspaceFactories={
        category === "workspace" ? (
          <WorkspaceFactoriesSection
            canManage={initialData.canManage}
            factories={loadWorkspaceFactoryOptions(workspaceSlug)}
            requestedManagement={requestedManagement}
            requestedSetup={resolvedSearchParams.factory}
            workspace={initialData.workspace}
          />
        ) : undefined
      }
      workspaceInvitations={data.workspaceInvitations}
      workspaceOAuthClients={
        category === "workspace" && initialData.canManage ? (
          <WorkspaceOAuthClients
            afterOAuthClient={
              z.string().uuid().safeParse(resolvedSearchParams.afterOAuthClient).data
            }
            afterOAuthGrant={afterOAuthGrant}
            workspaceSlug={workspaceSlug}
          />
        ) : undefined
      }
      workspaceProfile={data.workspaceProfile}
    />
  );
}
