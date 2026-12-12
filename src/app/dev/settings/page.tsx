import { notFound } from "next/navigation";
import Link from "next/link";

import { EmptyState } from "@/components/ui/page-sections";
import { isProductionDeploy } from "@/env/deploy";
import { verificationData } from "@/features/onboarding/fixtures";
import type { SettingsPageData } from "@/features/settings/data";
import { SettingsLoadingSkeleton } from "@/features/settings/loading-skeleton";
import { RunHistoryPanel } from "@/features/settings/run-history-section";
import {
  DangerActionsIsland,
  WorkspaceIdentityIsland,
} from "@/features/settings/islands/workspace-islands";
import type { SettingsCategory } from "@/features/settings/settings-categories";
import { SettingsFrame } from "@/features/settings/settings-frame";
import { SettingsServerShell } from "@/features/settings/settings-server-shell";
import {
  AdvancedCategory,
  categorySectionsClass,
  WorkspaceIntegrationsSections,
} from "@/features/settings/settings-shared-sections";
import { Section } from "@/features/settings/settings-ui";
import { WorkspaceFactoriesSection } from "@/features/settings/workspace-factories-section";
import { WorkspaceMemberSettings } from "@/features/settings/workspace-member-settings";
import { PersonalProviderAccess } from "@/features/settings/personal-provider-access";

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
 * `?category=` picks the section group, as the old Settings categories did: `personal` is the
 * Settings page; `integrations` (the default), `workspace` and `advanced` are the sections now
 * on the Workspace area pages, rendered without the Settings frame.
 */
function previewCategory(value: string | undefined): SettingsCategory {
  return value === "workspace" || value === "advanced" || value === "personal"
    ? value
    : "integrations";
}

/** Real Settings and Workspace components with deterministic data for visual review, without a database. */
export default async function SettingsPreviewPage({
  searchParams,
}: {
  searchParams: Promise<{
    category?: string;
    state?: string;
    role?: string;
    factory?: string;
    github?: string;
    provider?: string;
  }>;
}) {
  if (isProductionDeploy()) notFound();

  const { category, factory, github, provider, role, state } = await searchParams;
  const selectedCategory = previewCategory(category);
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
  const data: SettingsPageData = {
    ...onboarding,
    pipeline: onboarding.pipeline && {
      ...onboarding.pipeline,
      id: pipelineId,
      stages: onboarding.pipeline.stages.map((stage) => ({ ...stage, pipelineId })),
    },
    canManage,
    currentMember: { id: currentMember.id, role: currentMember.role },
    latestSandboxCapabilityCheck: null,
    usage: {
      totalCostUsd: 12.5,
      totalInputTokens: 24000,
      totalOutputTokens: 8000,
      totalRuns: 12,
      tokensUnavailable: false,
      costUnavailable: false,
      hasEstimatedTokens: false,
      hasEstimatedCost: false,
    },
    workspace: {
      ...onboarding.workspace,
      id: workspaceId,
      avatarPath: null,
      avatarUrl: null,
    },
    workspaceMembers: [...workspaceMembers],
    workspaceInvitations: [
      {
        acceptedAt: null,
        acceptedByMemberId: null,
        createdAt: "2026-05-16T18:00:00.000Z",
        email: "jordan@example.test",
        expiresAt: "2099-05-16T18:00:00.000Z",
        fullName: "Jordan Lee",
        id: "44444444-4444-4444-8444-444444444444",
        invitedByMemberId: onboarding.currentMember.id,
        lastSentAt: null,
        revokedAt: null,
        role: "member",
        status: "pending",
        updatedAt: "2026-05-16T18:00:00.000Z",
        workspaceId,
      },
    ],
  };
  data.github.installation = {
    appId: 123,
    id: "installation-preview",
    installationId: 123,
    installationUrl: "https://github.com/settings/installations",
    permissions: {},
    suspended: false,
    targetName: "acme",
    targetType: "Organization",
    updatedAt: "2026-05-16T18:00:00.000Z",
  };
  if (state === "empty") {
    data.github.repositories = [];
    data.github.primaryProfile = null;
    data.workspaceInvitations = [];
    data.usage = {
      ...data.usage,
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
  if (state === "missing-usage") {
    data.usage = {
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
  void setupData.catch(() => undefined);

  return (
    <main id="main-content" data-settings-fixture={state ?? "loaded"}>
      {selectedCategory === "personal" ? (
        <SettingsServerShell
          canManage={canManage}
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
                sandboxLabel: "Vercel Sandbox",
                sandboxReady: false,
              })}
              requestedProvider={provider}
              workspaceId={workspaceId}
              workspaceSlug={data.workspace.slug}
            />
          }
          workspaceId={workspaceId}
          workspaceProfile={Promise.resolve({
            avatarUrl: currentMember.avatarUrl,
            fullName: currentMember.fullName,
          })}
          workspaceSlug={data.workspace.slug}
        />
      ) : (
        <div className="mx-auto max-w-[880px] px-4 pt-4 pb-20 sm:px-8 sm:pt-7">
          {selectedCategory === "advanced" ? (
            <AdvancedCategory
              initialData={data}
              runHistory={
                canManage ? (
                  <RunHistoryPanel
                    options={[defaultFactory, supportFactory].map((option) => ({
                      ...option,
                      canManage,
                    }))}
                    requestedFactory={factory}
                    workspaceId={workspaceId}
                  />
                ) : undefined
              }
              usage={Promise.resolve(data.usage)}
            />
          ) : (
            <div className={categorySectionsClass}>
              {selectedCategory === "workspace" ? (
                <>
                  <WorkspaceIdentityIsland initialData={data} />
                  <WorkspaceFactoriesSection
                    canManage={canManage}
                    factories={Promise.resolve([defaultFactory, supportFactory])}
                    requestedSetup={factory}
                    workspace={data.workspace}
                  />
                  <WorkspaceMemberSettings
                    initialData={data}
                    invitations={Promise.resolve({
                      asOf: 0,
                      invitations: data.workspaceInvitations,
                    })}
                    setup={setupData}
                  />
                  <DangerActionsIsland initialData={data} />
                </>
              ) : (
                <WorkspaceIntegrationsSections
                  defaultFactory={Promise.resolve(defaultFactory)}
                  githubStatus={github ?? null}
                  initialData={data}
                  setupData={setupData}
                />
              )}
            </div>
          )}
        </div>
      )}
      {state === "error" ? (
        <aside
          aria-label="Fixture recovery"
          className="mx-auto max-w-[1080px] space-y-3 px-4 pb-8 sm:px-8"
        >
          <p className="type-body text-muted">
            This fixture can restore its setup data without connecting to a service.
          </p>
          <Link
            className="ui-button"
            href={`/dev/settings?category=${selectedCategory}&state=loaded`}
            prefetch={false}
          >
            Restore fixture setup data
          </Link>
        </aside>
      ) : null}
    </main>
  );
}
