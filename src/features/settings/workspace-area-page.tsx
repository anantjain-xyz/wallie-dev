import { redirect } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { z } from "zod";

import { forwardedFactoryManagementHref } from "@/features/factories/factory-management-links";
import { loadWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { GitHubLinkExisting } from "@/features/github/github-link-existing-form";
import { loadSettingsPageData, type SettingsDataScope } from "@/features/settings/data";
import {
  DangerActionsIsland,
  WorkspaceIdentityIsland,
} from "@/features/settings/islands/workspace-islands";
import {
  categorySectionsClass,
  SettingsSectionFallback,
  WorkspaceIntegrationsSections,
  WorkspaceUsageSections,
} from "@/features/settings/settings-shared-sections";
import { Section } from "@/features/settings/settings-ui";
import { WorkspaceBotModelSection } from "@/features/settings/workspace-bot-model-section-lazy";
import {
  WORKSPACE_AREA_SECTIONS_ID,
  WorkspaceAreaNavigation,
} from "@/features/settings/workspace-area-navigation";
import {
  WORKSPACE_AREA_MANAGERS_ONLY_PAGE,
  WORKSPACE_AREA_PAGE_LABELS,
} from "@/features/settings/workspace-area-pages";
import { WorkspaceFactoriesSection } from "@/features/settings/workspace-factories-section";
import { WorkspaceMemberSettings } from "@/features/settings/workspace-member-settings";
import { WorkspaceOAuthClients } from "@/features/settings/workspace-oauth-clients";
import type { WorkspaceAreaPage } from "@/lib/routes";
import { readFirstValue } from "@/lib/utils";

type WorkspaceAreaSearchParams = {
  afterOAuthClient?: string | string[];
  afterOAuthGrant?: string | string[];
  factory?: string | string[];
  github?: string | string[];
  manageFactory?: string | string[];
  reason?: string | string[];
};

/**
 * The data scope each page loads through `loadSettingsPageData`. The sections keep the role
 * gates they had in Settings.
 */
const WORKSPACE_AREA_DATA_SCOPES: Record<WorkspaceAreaPage, SettingsDataScope> = {
  general: "workspace",
  members: "workspace",
  factories: "workspace",
  integrations: "integrations",
  access: "workspace",
  usage: "usage",
};

const WORKSPACE_AREA_TAGLINES: Record<WorkspaceAreaPage, string> = {
  general: "This workspace’s name and avatar, the default model for its bots, and deleting it.",
  members: "People in this workspace and pending invitations.",
  factories:
    "The factories in this workspace. Create one or restore an archived one here. Rename or archive a factory from its Access page.",
  integrations:
    "Connections every factory in this workspace shares: GitHub, Linear, sandboxes, run concurrency and workspace secrets. Also the workspace setup check, and the default factory’s policies until they move under Factory.",
  access: "Apps registered to act in this workspace, and the connections members have made.",
  usage:
    "Workspace usage, run exports, and maintenance. Each factory sets its run retention in Factory → Policies.",
};

const uuid = z.string().uuid();

/** The route component of one Workspace area page. */
export function workspaceAreaPage(page: WorkspaceAreaPage) {
  return async function WorkspaceAreaRoute({
    params,
    searchParams,
  }: {
    params: Promise<{ workspaceSlug: string }>;
    searchParams: Promise<WorkspaceAreaSearchParams>;
  }) {
    const [{ workspaceSlug }, query] = await Promise.all([params, searchParams]);
    return <WorkspaceAreaPageView page={page} searchParams={query} workspaceSlug={workspaceSlug} />;
  };
}

/**
 * One Workspace area page. It loads its sections' data (`loadSettingsPageData`, RLS client)
 * and shows owner and admin sections only to them.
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
  const data = await loadSettingsPageData(workspaceSlug, WORKSPACE_AREA_DATA_SCOPES[page]);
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
            <WorkspaceBotModelSection workspaceId={workspace.id} />
            <DangerActionsIsland initialData={initialData} />
          </>
        );
        break;
      case "members":
        sections = (
          <WorkspaceMemberSettings
            initialData={initialData}
            invitations={data.workspaceInvitations}
            members={data.workspaceMembers}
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
        sections = data.setupData && (
          <WorkspaceIntegrationsSections
            defaultFactory={loadWorkspaceFactoryOptions(workspaceSlug)
              .then((factories) =>
                factories.find(({ isDefault, status }) => isDefault && status === "active"),
              )
              .catch(() => undefined)}
            githubLinkExisting={
              <GitHubLinkExisting
                canManage={canManage}
                github={initialData.github}
                source="settings"
                workspaceId={workspace.id}
              />
            }
            githubReason={readFirstValue(searchParams.reason) ?? null}
            githubStatus={readFirstValue(searchParams.github) ?? null}
            initialData={initialData}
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
        sections = <WorkspaceUsageSections initialData={initialData} usage={data.usage} />;
        break;
    }
  }

  return (
    <WorkspaceAreaFrame page={page} role={currentMember.role} workspaceId={workspace.id}>
      {sections}
    </WorkspaceAreaFrame>
  );
}

/**
 * A Workspace area page around its sections: title row, tagline, and the shared leave guards
 * and hash handling. The `/dev/settings` fixture renders it too, so it matches the real page.
 */
export function WorkspaceAreaFrame({
  children,
  page,
  role,
  workspaceId,
}: {
  children: ReactNode;
  page: WorkspaceAreaPage;
  role: string;
  workspaceId: string;
}) {
  return (
    <div className="min-h-full bg-page">
      <div className="mx-auto max-w-[880px] px-4 pt-4 pb-20 sm:px-8 sm:pt-7">
        <header className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-border pb-2 sm:mb-6 sm:pb-3">
          <div className="min-w-0">
            <p className="type-secondary text-muted">Workspace</p>
            <h1 className="type-page-title">{WORKSPACE_AREA_PAGE_LABELS[page]}</h1>
          </div>
          <p className="type-secondary text-muted max-sm:hidden">Workspace {role}</p>
          <p className="w-full max-w-[72ch] type-secondary text-muted">
            {WORKSPACE_AREA_TAGLINES[page]}
          </p>
        </header>
        <WorkspaceAreaNavigation key={workspaceId}>
          {/* Usage renders its own section list. */}
          <div className="min-w-0" id={WORKSPACE_AREA_SECTIONS_ID}>
            {page === "usage" ? children : <div className={categorySectionsClass}>{children}</div>}
          </div>
        </WorkspaceAreaNavigation>
      </div>
    </div>
  );
}
