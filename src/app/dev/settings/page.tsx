import { notFound } from "next/navigation";

import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/page-sections";
import { isProductionDeploy } from "@/env/deploy";
import { GitHubLinkExistingForm } from "@/features/github/github-link-existing-form";
import {
  githubInstallationChoices,
  githubInstallationPreview,
  linkableGitHubInstallations,
  profile,
  repository,
  verificationData,
  workspaceSecret,
} from "@/features/onboarding/fixtures";
import type { SettingsPageData, WorkspaceUsageData } from "@/features/settings/data";
import { SettingsLoadingSkeleton } from "@/features/settings/loading-skeleton";
import {
  DangerActionsIsland,
  WorkspaceIdentityIsland,
} from "@/features/settings/islands/workspace-islands";
import { SettingsFrame } from "@/features/settings/settings-frame";
import { LeaveWorkspaceSection } from "@/features/settings/leave-workspace-section";
import { SettingsServerShell } from "@/features/settings/settings-server-shell";
import {
  WorkspaceIntegrationsSections,
  WorkspaceUsageSections,
} from "@/features/settings/settings-shared-sections";
import { Section } from "@/features/settings/settings-ui";
import { WorkspaceAreaFrame } from "@/features/settings/workspace-area-page";
import { WorkspaceFactoriesSection } from "@/features/settings/workspace-factories-section";
import { WorkspaceMemberSettings } from "@/features/settings/workspace-member-settings";
import { PersonalProviderAccess } from "@/features/settings/personal-provider-access";
import type { WorkspaceInvitation } from "@/lib/workspace-invitations/contracts";

import { WorkspaceBotModelFixture, WorkspaceBotModelFixtures } from "./bot-model-fixtures";
import { BotSpendFixtures } from "./bot-spend-fixtures";
import { PersonalSlackFixture } from "./personal-slack-fixture";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const pipelineId = "55555555-5555-4555-8555-555555555555";
const defaultFactory = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "Product factory",
  slug: "product",
  isDefault: true,
  status: "active",
} as const;
const supportFactory = {
  id: "33333333-3333-4333-8333-333333333333",
  name: "Support factory",
  slug: "support",
  isDefault: false,
  status: "active",
} as const;

/**
 * `?page=` picks a Workspace area page (`general`, `members`, `factories`, `integrations`, or
 * `usage`), rendered in the real Workspace page frame. `?category=personal` is the Settings page.
 * The old Settings categories still work: `integrations` (the default) and `advanced` (Usage &
 * retention) are their pages, and `workspace` shows General, Factories and Members on one page.
 */
type PreviewPage =
  | "personal"
  | "workspace"
  | "general"
  | "members"
  | "factories"
  | "integrations"
  | "usage";

function previewPage(page: string | undefined, category: string | undefined): PreviewPage {
  if (category === "personal") return "personal";
  if (
    page === "general" ||
    page === "members" ||
    page === "factories" ||
    page === "integrations" ||
    page === "usage"
  )
    return page;
  if (category === "advanced") return "usage";
  return category === "workspace" ? "workspace" : "integrations";
}

/** Real Settings and Workspace components with deterministic data for visual review, without a database. */
export default async function SettingsPreviewPage({
  searchParams,
}: {
  searchParams: Promise<{
    botModel?: string;
    botSpend?: string;
    category?: string;
    state?: string;
    role?: string;
    factory?: string;
    github?: string;
    page?: string;
    provider?: string;
    reason?: string;
  }>;
}) {
  if (isProductionDeploy()) notFound();

  const { botModel, botSpend, category, factory, github, page, provider, reason, role, state } =
    await searchParams;
  const selectedPage = previewPage(page, category);
  const memberRole = role === "admin" || role === "member" ? role : "owner";
  const canManage = memberRole !== "member";
  if (state === "loading") {
    // What the Settings route shows while it loads: the real frame around the skeleton.
    return (
      <main id="main-content" data-settings-fixture="loading">
        <SettingsFrame
          canManage={canManage}
          workspaceId={workspaceId}
          workspaceSlug={verificationData().workspace.slug}
        >
          <SettingsLoadingSkeleton />
        </SettingsFrame>
      </main>
    );
  }
  const onboarding = verificationData();
  const workspaceMembers = [
    {
      id: "member-1",
      fullName: "Riley Park",
      email: "riley@example.test",
      avatarUrl: null,
      role: "owner",
    },
    {
      id: "member-2",
      fullName: "Morgan Lee",
      email: "morgan@example.test",
      avatarUrl: null,
      role: "admin",
    },
    {
      id: "member-3",
      fullName: "Casey Wells",
      email: "casey@example.test",
      avatarUrl: null,
      role: "member",
    },
  ] as const;
  const currentMember =
    workspaceMembers.find((member) => member.role === memberRole) ?? workspaceMembers[0];
  let usage: WorkspaceUsageData = {
    totalCostUsd: 12.5,
    totalInputTokens: 24000,
    totalOutputTokens: 8000,
    totalRuns: 12,
    tokensUnavailable: false,
    costUnavailable: false,
    hasEstimatedTokens: false,
    hasEstimatedCost: false,
  };
  let workspaceInvitations: WorkspaceInvitation[] = [
    {
      createdAt: "2026-05-16T18:00:00.000Z",
      email: "jordan@example.test",
      expiresAt: "2099-05-16T18:00:00.000Z",
      fullName: "Jordan Lee",
      id: "44444444-4444-4444-8444-444444444444",
      lastSentAt: null,
      role: "member",
      status: "pending",
      updatedAt: "2026-05-16T18:00:00.000Z",
      workspaceId,
    },
  ];
  const data: SettingsPageData = {
    ...onboarding,
    pipeline: onboarding.pipeline && {
      ...onboarding.pipeline,
      id: pipelineId,
      stages: onboarding.pipeline.stages.map((stage) => ({ ...stage, pipelineId })),
    },
    canManage,
    currentMember: { id: currentMember.id, role: currentMember.role },
    workspace: {
      ...onboarding.workspace,
      id: workspaceId,
      avatarUrl: null,
      deletionRequested: state === "deleting",
    },
    workspaceMembers: [...workspaceMembers],
  };
  data.github.installation = {
    ...githubInstallationPreview,
    installationUrl: "https://github.com/settings/installations",
    targetName: "acme",
    updatedAt: "2026-05-16T18:00:00.000Z",
  };
  if (state === "github-link-existing" || state === "github-link-choose") {
    // Nothing linked yet, with installations from the fixture user's other workspaces
    // (and, for github-link-choose, the ones GitHub listed after Find on GitHub).
    data.github.installation = null;
    data.github.repositories = [];
    data.github.primaryProfile = null;
  }
  if (state === "secrets") {
    // Run environment variables next to a reserved name that runs never receive.
    data.workspaceSecrets = [
      workspaceSecret("DATABASE_URL", { valuePreview: "...5432/dev" }),
      workspaceSecret("GITHUB_TOKEN", { valuePreview: "...a1b2c3" }),
      workspaceSecret("STRIPE_SECRET_KEY", { valuePreview: "...9f8e7d" }),
    ];
  }
  if (state === "empty") {
    data.github.repositories = [];
    data.github.primaryProfile = null;
    workspaceInvitations = [];
    usage = {
      ...usage,
      totalCostUsd: 0,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalRuns: 0,
    };
  }
  if (state === "provider-blocked") {
    data.setupHealth.codexConnection = {
      ...data.setupHealth.codexConnection,
      connected: false,
      credentialType: null,
      status: "missing",
    };
  }
  if (state === "linear-renamed-status") {
    data.linearStatuses = [
      { mappedNames: ["Done"], name: "Shipped" },
      { mappedNames: ["Todo"], name: "Todo" },
      { mappedNames: [], name: "Triage" },
      { mappedNames: [], name: "Waiting on customer" },
    ];
  }
  if (state === "linear-connected" || state === "linear-reconnect") {
    // A saved Linear key with only the default routing row that every workspace gets: Verify
    // setup counts Linear as connected, as onboarding's Verify step does.
    data.workspaceSecrets = [
      ...data.workspaceSecrets,
      workspaceSecret("LINEAR_API_KEY", { valuePreview: "lin_api_...a1b2" }),
    ];
    data.setupHealth.linearKey = {
      configured: true,
    };
    // The key was replaced after the connector was set up: Linear asks to be reconnected.
    if (state === "linear-reconnect") data.setupHealth.linearConnector = "needs_reconnect";
  }
  if (state === "linear-undecided") {
    // No Linear key and Linear not skipped in setup: Verify setup offers the fix, and the
    // sandbox check waits on it.
    data.onboarding = { ...data.onboarding, skippedSteps: [] };
  }
  if (state === "repository-change") {
    // Finished setup with a second repository: Edit repository profile there asks before changing
    // the setup repository.
    const other = repository("repo-b", { profile: profile("repo-b", { isPrimary: false }) });
    other.onboarding.status = "ready";
    data.github.repositories = [...data.github.repositories, other];
    data.onboarding = { ...data.onboarding, currentStep: "verify", status: "completed" };
  }
  if (state === "missing-usage") {
    usage = {
      totalCostUsd: null,
      totalInputTokens: null,
      totalOutputTokens: null,
      totalRuns: 4,
      tokensUnavailable: true,
      costUnavailable: true,
      hasEstimatedTokens: false,
      hasEstimatedCost: false,
    };
  }

  // Mirror the production streaming shell, including its error treatment.
  const setupData =
    state === "error"
      ? Promise.reject<SettingsPageData>(new Error("Preview setup unavailable"))
      : Promise.resolve(data);
  const members = setupData.then(({ workspaceMembers }) => workspaceMembers);
  void members.catch(() => undefined);

  const workspaceSections = {
    general: (
      <>
        <WorkspaceIdentityIsland initialData={data} />
        {/* The real section reads its route; the fixture shows it as it loads with no default. */}
        <WorkspaceBotModelFixture
          value={{ model: null, revision: 0, updatedAt: null, canManage }}
        />
        <DangerActionsIsland initialData={data} />
      </>
    ),
    factories: (
      <WorkspaceFactoriesSection
        canManage={canManage}
        factories={Promise.resolve([defaultFactory, supportFactory])}
        requestedSetup={factory}
        workspace={data.workspace}
      />
    ),
    members: (
      <WorkspaceMemberSettings
        initialData={data}
        invitations={Promise.resolve({ asOf: 0, invitations: workspaceInvitations })}
        members={members}
      />
    ),
  };

  return (
    <main id="main-content" data-settings-fixture={state ?? "loaded"}>
      {selectedPage === "personal" ? (
        <SettingsServerShell
          canManage={canManage}
          isOwner={memberRole === "owner"}
          leaveWorkspace={
            <LeaveWorkspaceSection
              isOwner={memberRole === "owner"}
              workspaceId={workspaceId}
              workspaceName={data.workspace.name}
              workspaceSlug={data.workspace.slug}
            />
          }
          personalConnections={
            <Section anchorId="connected-clients" title="My connected apps">
              <EmptyState
                density="compact"
                description="When you approve an app’s sign-in request, it appears here."
                illustration="shield-idle"
                title="No active connections"
              />
            </Section>
          }
          personalProviderAccess={
            <PersonalProviderAccess
              canManageWorkspace={canManage}
              context={Promise.resolve({
                provider: "codex",
                sandboxReady: false,
              })}
              requestedProvider={provider}
              workspaceId={workspaceId}
              workspaceSlug={data.workspace.slug}
            />
          }
          personalSlack={
            state === "slack-no-factory" ? (
              <PersonalSlackFixture workspaceId={workspaceId} />
            ) : undefined
          }
          workspaceId={workspaceId}
          workspaceProfile={Promise.resolve({
            avatarUrl: currentMember.avatarUrl,
            fullName: currentMember.fullName,
          })}
          workspaceSlug={data.workspace.slug}
        />
      ) : (
        <WorkspaceAreaFrame
          page={selectedPage === "workspace" ? "general" : selectedPage}
          role={currentMember.role}
          workspaceId={workspaceId}
        >
          {selectedPage === "general" && botModel ? (
            // `?page=general&botModel=1`: Bot model in each state, over fixture data.
            <WorkspaceBotModelFixtures />
          ) : selectedPage === "usage" && botSpend ? (
            // `?page=usage&botSpend=1`: Bot spending in each state, over fixture data.
            <BotSpendFixtures />
          ) : selectedPage === "usage" ? (
            <WorkspaceUsageSections initialData={data} usage={Promise.resolve(usage)} />
          ) : selectedPage === "integrations" ? (
            <WorkspaceIntegrationsSections
              defaultFactory={Promise.resolve(defaultFactory)}
              githubLinkExisting={
                (state === "github-link-existing" || state === "github-link-choose") &&
                canManage ? (
                  <GitHubLinkExistingForm
                    choices={state === "github-link-choose" ? githubInstallationChoices : []}
                    installations={linkableGitHubInstallations}
                    open
                    source="settings"
                    workspaceId={workspaceId}
                  />
                ) : null
              }
              githubReason={reason ?? null}
              githubStatus={github ?? null}
              initialData={data}
              setupData={setupData}
            />
          ) : selectedPage === "workspace" ? (
            <>
              <WorkspaceIdentityIsland initialData={data} />
              {workspaceSections.factories}
              {workspaceSections.members}
              <DangerActionsIsland initialData={data} />
            </>
          ) : (
            workspaceSections[selectedPage]
          )}
        </WorkspaceAreaFrame>
      )}
      {state === "error" ? (
        <aside
          aria-label="Fixture recovery"
          className="mx-auto max-w-[1080px] space-y-3 px-4 pb-8 sm:px-8"
        >
          <p className="type-body text-muted">
            This fixture can restore its setup data without connecting to a service.
          </p>
          <ButtonLink
            className="ui-button"
            href={`/dev/settings?${
              selectedPage === "personal" || selectedPage === "workspace"
                ? `category=${selectedPage}`
                : `page=${selectedPage}`
            }&state=loaded`}
            prefetch={false}
          >
            Restore fixture setup data
          </ButtonLink>
        </aside>
      ) : null}
    </main>
  );
}
