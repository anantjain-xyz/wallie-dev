import { redirect } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { z } from "zod";

import { forwardedFactoryManagementHref } from "@/features/factories/factory-management-links";
import { loadWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { loadSettingsPageData } from "@/features/settings/data";
import {
  DangerActionsIsland,
  WorkspaceIdentityIsland,
} from "@/features/settings/islands/workspace-islands";
import { LinearStageRoutingSection } from "@/features/settings/linear-stage-routing-panel";
import { RunHistorySection } from "@/features/settings/run-history-section";
import {
  AdvancedCategory,
  categorySectionsClass,
  SettingsSectionFallback,
  WorkspaceIntegrationsSections,
} from "@/features/settings/settings-shared-sections";
import { Section } from "@/features/settings/settings-ui";
import {
  WORKSPACE_AREA_SECTIONS_ID,
  WorkspaceAreaNavigation,
} from "@/features/settings/workspace-area-navigation";
import type { SettingsCategory } from "@/features/settings/settings-categories";
import {
  WORKSPACE_AREA_MANAGERS_ONLY_PAGE,
  WORKSPACE_AREA_PAGE_LABELS,
} from "@/features/settings/workspace-area-pages";
import { WorkspaceFactoriesSection } from "@/features/settings/workspace-factories-section";
import { WorkspaceMemberSettings } from "@/features/settings/workspace-member-settings";
import { WorkspaceOAuthClients } from "@/features/settings/workspace-oauth-clients";
import type { WorkspaceAreaPage } from "@/lib/routes";

export type WorkspaceAreaSearchParams = {
  afterOAuthClient?: string | string[];
  afterOAuthGrant?: string | string[];
  factory?: string | string[];
  github?: string | string[];
  manageFactory?: string | string[];
};

/**
 * The data scope each page loads through `loadSettingsPageData`. The keys are the former
 * Settings category names (`advanced` is Usage & retention); the sections keep the role
 * gates they had in Settings.
 */
const WORKSPACE_AREA_CATEGORIES: Record<WorkspaceAreaPage, SettingsCategory> = {
  general: "workspace",
  members: "workspace",
  factories: "workspace",
  integrations: "integrations",
  access: "workspace",
  usage: "advanced",
};

const WORKSPACE_AREA_TAGLINES: Record<WorkspaceAreaPage, string> = {
  general: "This workspace’s name and avatar, and leaving or deleting it.",
  members: "People in this workspace and pending invitations.",
  factories: "The factories in this workspace. Create, rename, archive and restore them here.",
  integrations:
    "Connections every factory in this workspace shares: GitHub, Linear, sandboxes, run concurrency and workspace secrets. Also the workspace setup check, and the default factory’s policies until they move under Factory.",
  access: "Apps registered to act in this workspace, and the connections members have made.",
  usage: "Workspace usage, run retention and exports, and maintenance.",
};

const uuid = z.string().uuid();

function firstValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * One Workspace area page. It loads its sections' data (`loadSettingsPageData`, RLS client),
 * renders the section components that used to be on Settings, and applies the role gates they
 * had there: sections Settings showed only to owners and admins are shown only to them here.
 */
export async function WorkspaceAreaPageView({
  page,
  searchParams,
  workspaceSlug,
}: {
  page: WorkspaceAreaPage;
  searchParams: WorkspaceAreaSearchParams;
  workspaceSlug: string;
}) {
  const label = WORKSPACE_AREA_PAGE_LABELS[page];
  const requestedManagement = uuid.safeParse(searchParams.manageFactory).data?.toLowerCase();
  if (page === "factories" && requestedManagement) {
    // An active factory's members and details live on its Access page, so
    // `?manageFactory=` follows it there; archived factories keep their restore panel here.
    const forward = forwardedFactoryManagementHref(
      workspaceSlug,
      await loadWorkspaceFactoryOptions(workspaceSlug).catch(() => []),
      requestedManagement,
    );
    if (forward) redirect(forward);
  }
  const data = await loadSettingsPageData(workspaceSlug, WORKSPACE_AREA_CATEGORIES[page]);
  const initialData = await data.initialData;
  const { canManage, currentMember, workspace } = initialData;
  const afterOAuthGrant = uuid.safeParse(searchParams.afterOAuthGrant).data;

  let sections: ReactNode;
  if (page === WORKSPACE_AREA_MANAGERS_ONLY_PAGE && !canManage) {
    sections = (
      <Section anchorId="workspace-managers-only" title={label}>
        <p className="type-body text-muted">Only workspace owners and admins can open this page.</p>
      </Section>
    );
  } else {
    switch (page) {
      case "general":
        sections = (
          <>
            <WorkspaceIdentityIsland initialData={initialData} />
            <DangerActionsIsland initialData={initialData} />
          </>
        );
        break;
      case "members":
        sections = (
          <WorkspaceMemberSettings
            initialData={initialData}
            invitations={data.workspaceInvitations}
            setup={data.setupData}
          />
        );
        break;
      case "factories":
        sections = (
          <WorkspaceFactoriesSection
            canManage={canManage}
            factories={loadWorkspaceFactoryOptions(workspaceSlug)}
            requestedManagement={requestedManagement}
            requestedSetup={searchParams.factory}
            workspace={workspace}
          />
        );
        break;
      case "integrations":
        sections = (
          <WorkspaceIntegrationsSections
            defaultFactory={loadWorkspaceFactoryOptions(workspaceSlug)
              .then((factories) =>
                factories.find(({ isDefault, status }) => isDefault && status === "active"),
              )
              .catch(() => undefined)}
            githubStatus={firstValue(searchParams.github) ?? null}
            initialData={initialData}
            linearStageRouting={
              <Suspense fallback={null}>
                <LinearStageRoutingSection
                  requestedFactory={searchParams.factory}
                  workspaceId={workspace.id}
                  workspaceSlug={workspaceSlug}
                />
              </Suspense>
            }
            setupData={data.setupData}
          />
        );
        break;
      case "access":
        sections = (
          <Suspense
            fallback={
              <SettingsSectionFallback
                anchors={["oauth-clients", "workspace-oauth-connections"]}
                label="workspace OAuth clients"
              />
            }
          >
            <WorkspaceOAuthClients
              afterOAuthClient={uuid.safeParse(searchParams.afterOAuthClient).data}
              afterOAuthGrant={afterOAuthGrant}
              workspaceSlug={workspaceSlug}
            />
          </Suspense>
        );
        break;
      case "usage":
        sections = (
          <AdvancedCategory
            initialData={initialData}
            runHistory={
              canManage ? (
                <Suspense
                  fallback={
                    <SettingsSectionFallback
                      anchors={["run-history"]}
                      label="retention and exports"
                    />
                  }
                >
                  <RunHistorySection
                    requestedFactory={searchParams.factory}
                    workspaceId={workspace.id}
                    workspaceSlug={workspaceSlug}
                  />
                </Suspense>
              ) : undefined
            }
            usage={data.usage}
          />
        );
        break;
    }
  }

  return (
    <div className="min-h-full bg-sheet dark:bg-canvas">
      <div className="mx-auto max-w-[880px] px-4 pt-4 pb-20 sm:px-8 sm:pt-7">
        <header className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-border pb-2 sm:mb-6 sm:pb-3">
          <div className="min-w-0">
            <p className="type-secondary text-muted">Workspace</p>
            <h1 className="type-page-title">{label}</h1>
          </div>
          <p className="type-secondary text-muted max-sm:hidden">Workspace {currentMember.role}</p>
          <p className="w-full max-w-[72ch] type-secondary text-muted">
            {WORKSPACE_AREA_TAGLINES[page]}
          </p>
        </header>
        <WorkspaceAreaNavigation key={workspace.id}>
          {/* Usage renders its own section list. */}
          <div className="min-w-0" id={WORKSPACE_AREA_SECTIONS_ID}>
            {page === "usage" ? sections : <div className={categorySectionsClass}>{sections}</div>}
          </div>
        </WorkspaceAreaNavigation>
      </div>
    </div>
  );
}
