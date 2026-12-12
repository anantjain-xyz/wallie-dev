import Link from "next/link";
import { Suspense, type ReactNode } from "react";

import type {
  SettingsInitialData,
  SettingsPageData,
  SettingsSetupData,
  SettingsWorkspaceProfile,
  WorkspaceInvitationsSnapshot,
  WorkspaceUsageData,
} from "@/features/settings/data";
import {
  FactorySettingsPanel,
  FactorySettingsProvider,
} from "@/features/settings/factory-settings";
import { MaintenanceIsland, VerifySetupIsland } from "@/features/settings/islands/advanced-islands";
import { FactoryManagementNavigation } from "@/features/settings/islands/factory-management-navigation";
import {
  GithubIntegrationIsland,
  LinearIntegrationIsland,
  RepositoryIntegrationIsland,
  RuntimeIntegrationIsland,
  VercelIntegrationIsland,
  WorkspaceSecretsIntegrationIsland,
} from "@/features/settings/islands/integration-islands";
import {
  DefaultDeliveryPolicy,
  DefaultPipelineHandoff,
} from "@/features/settings/default-pipeline-handoff";
import { PersonalSettingsNavigation } from "@/features/settings/personal-settings-navigation";
import {
  DangerActionsIsland,
  WorkspaceIdentityIsland,
} from "@/features/settings/islands/workspace-islands";
import { SettingsCategoryNav } from "@/features/settings/settings-category-nav";
import {
  SETTINGS_CATEGORY_LINKS,
  type SettingsCategory,
} from "@/features/settings/settings-categories";
import { Section, UsageSummary } from "@/features/settings/settings-ui";
import { WorkspaceConcurrencySection } from "@/features/settings/workspace-concurrency-section";
import {
  WorkspaceMemberSettings,
  WorkspacePersonalProfile,
} from "@/features/settings/workspace-member-settings";
import { factorySettingsPath, workspaceFactoryDefinitionPath } from "@/lib/routes";

// Top-level section headers, whether the section is plain or collapsible (`Section` with
// `disclosure` puts its header inside a `<details>`).
const categorySectionsClass =
  "space-y-7 sm:space-y-8 [&>section>.settings-section-header]:items-center [&>section>.settings-section-header]:border-b-0 [&>section>.settings-section-header]:pb-0 [&>section>.settings-section-header]:mb-3 [&>section>header_p]:max-w-[72ch] [&>section>details>.settings-section-header]:items-center [&>section>details>.settings-section-header]:border-b-0 [&>section>details>.settings-section-header]:pb-0 [&>section>details>.settings-section-header]:mb-3 [&>section>details>header_p]:max-w-[72ch]";

type SettingsServerShellProps = {
  category: SettingsCategory;
  connectorSettings?: ReactNode;
  defaultFactory?: Promise<{ id: string; name: string } | undefined>;
  initialData: SettingsInitialData;
  /** Per-factory Linear stage routing, rendered inside the Linear section. */
  linearStageRouting?: ReactNode;
  personalConnections?: ReactNode;
  personalProviderAccess?: ReactNode;
  /** Retention and exports, rendered for workspace managers in Usage & retention. */
  runHistory?: ReactNode;
  searchState: { githubStatus: string | null };
  setupData: Promise<SettingsSetupData>;
  usage: Promise<WorkspaceUsageData>;
  workspaceFactories?: ReactNode;
  workspaceInvitations: Promise<WorkspaceInvitationsSnapshot>;
  workspaceOAuthClients?: ReactNode;
  workspaceProfile?: Promise<SettingsWorkspaceProfile>;
};

const EMPTY_USAGE: WorkspaceUsageData = {
  totalCostUsd: 0,
  totalInputTokens: 0,
  totalOutputTokens: 0,
  totalRuns: 0,
  tokensUnavailable: false,
  costUnavailable: false,
  hasEstimatedTokens: false,
  hasEstimatedCost: false,
};

function completeSettingsData(
  initialData: SettingsInitialData,
  setupData: SettingsSetupData,
): SettingsPageData {
  return {
    ...initialData,
    ...setupData,
    usage: EMPTY_USAGE,
    workspaceInvitations: [],
  };
}

async function settle<T>(promise: Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  try {
    return { ok: true, value: await promise };
  } catch {
    return { ok: false };
  }
}

export function SettingsSectionFallback({
  label,
  minHeight = "min-h-52",
}: {
  label: string;
  minHeight?: string;
}) {
  return (
    <section
      aria-busy="true"
      aria-label={`Loading ${label}`}
      className={`${minHeight} rounded-content border border-border bg-sheet p-5`}
      role="status"
    >
      <div className="h-5 w-40 animate-pulse rounded-content bg-control-hover motion-reduce:animate-none" />
      <div className="mt-4 h-4 w-full max-w-xl animate-pulse rounded-content bg-control-hover motion-reduce:animate-none" />
      <div className="mt-8 h-20 animate-pulse rounded-content bg-control-hover motion-reduce:animate-none" />
    </section>
  );
}

export function SettingsSectionError({
  label,
  minHeight = "min-h-52",
}: {
  label: string;
  minHeight?: string;
}) {
  return (
    <section
      className={`${minHeight} rounded-content border border-danger/20 bg-danger-soft p-5 text-danger`}
      role="alert"
    >
      <h2 className="type-section-title text-danger">Couldn’t load {label.toLowerCase()}.</h2>
      <p className="mt-2 text-sm">Refresh the page to try again.</p>
    </section>
  );
}

async function WorkspaceConnectionDetails({
  initialData,
  linearStageRouting,
  setupData,
}: SettingsServerShellProps) {
  const setup = await settle(setupData);
  if (!setup.ok) {
    return <SettingsSectionError label="Integration details" minHeight="min-h-96" />;
  }
  const data = completeSettingsData(initialData, setup.value);
  return (
    <>
      <RepositoryIntegrationIsland initialData={data} />
      <LinearIntegrationIsland initialData={data} stageRouting={linearStageRouting} />
      <VercelIntegrationIsland initialData={data} />
      <WorkspaceConcurrencySection canManage={data.canManage} workspaceId={data.workspace.id} />
      <WorkspaceSecretsIntegrationIsland initialData={data} />
    </>
  );
}

async function IntegrationDetails({
  defaultFactory,
  initialData,
  setupData,
}: SettingsServerShellProps) {
  const setup = await settle(setupData);
  if (!setup.ok) {
    return <SettingsSectionError label="Factory configuration and setup checks" />;
  }
  const data = completeSettingsData(initialData, setup.value);
  const factory = await defaultFactory;
  const factoryName = factory?.name;
  const editorHref =
    data.canManage && factory
      ? workspaceFactoryDefinitionPath(data.workspace.slug, { factory: factory.id })
      : undefined;
  return (
    <>
      <Section
        anchorId="factory-configuration"
        disclosure={{ summary: factoryName }}
        tagline={`${factoryName ? `${factoryName} is the workspace default.` : "These settings apply to the default factory."}${data.canManage ? " Review, test and publish drafts in Factory." : ""}`}
        title="Default factory"
      >
        <FactorySettingsPanel defaultFactoryId={factory?.id} workspaceSlug={data.workspace.slug} />
      </Section>
      <DefaultPipelineHandoff
        canManage={data.canManage}
        editorHref={editorHref}
        factoryName={factoryName}
        pipeline={data.canManage ? null : data.pipeline}
        workspaceMembers={data.canManage ? [] : data.workspaceMembers}
      />
      <DefaultDeliveryPolicy
        canManage={data.canManage}
        defaultFactoryId={factory?.id}
        livePipelineId={data.pipeline?.id}
        workspaceId={data.workspace.id}
        workspaceSlug={data.workspace.slug}
      />
      <RuntimeIntegrationIsland
        defaultFactoryId={factory?.id}
        defaultFactoryName={factoryName}
        initialData={data}
      />
      <VerifySetupIsland
        defaultFactoryId={factory?.id}
        defaultFactoryName={factoryName}
        initialData={data}
        pipelineRecoveryHref={editorHref ? `${editorHref}#factory-setup` : undefined}
      />
    </>
  );
}

function IntegrationsCategory(props: SettingsServerShellProps) {
  const { canManage, github, workspace } = props.initialData;
  return (
    <FactorySettingsProvider canManage={canManage} key={workspace.id} workspaceId={workspace.id}>
      <div className={categorySectionsClass}>
        {/* Every outline entry is a direct child here so it gets the same h2 header styling. */}
        <GithubIntegrationIsland
          canManage={canManage}
          github={github}
          githubStatus={props.searchState.githubStatus}
          workspaceId={workspace.id}
        />
        <Suspense
          fallback={<SettingsSectionFallback label="integration details" minHeight="min-h-96" />}
        >
          <WorkspaceConnectionDetails {...props} />
        </Suspense>
        {props.connectorSettings}
        <Suspense
          fallback={
            <SettingsSectionFallback label="default factory configuration and setup checks" />
          }
        >
          <IntegrationDetails {...props} />
        </Suspense>
      </div>
    </FactorySettingsProvider>
  );
}

async function UsageSection({
  usage,
  workspaceSlug,
}: {
  usage: Promise<WorkspaceUsageData>;
  workspaceSlug: string;
}) {
  const result = await settle(usage);
  if (!result.ok) {
    return <SettingsSectionError label="Usage" />;
  }
  return (
    <Section
      anchorId="usage"
      disclosure={{
        summary: `${new Intl.NumberFormat().format(result.value.totalRuns)} ${result.value.totalRuns === 1 ? "run" : "runs"} started`,
      }}
      tagline="All-time usage for this workspace, including failed runs. Cost is based on reported or estimated usage, not your provider bill."
      title="Usage"
    >
      <UsageSummary usage={result.value} />
      <p className="mt-3 type-secondary text-muted">
        <Link
          className="text-accent underline underline-offset-4"
          href={factorySettingsPath(workspaceSlug, "agent-runtime")}
          prefetch={false}
        >
          Execution policy
        </Link>{" "}
        for new sessions
      </p>
    </Section>
  );
}

function AdvancedCategory(props: SettingsServerShellProps) {
  return (
    <div className={categorySectionsClass}>
      <Suspense fallback={<SettingsSectionFallback label="usage" />}>
        <UsageSection usage={props.usage} workspaceSlug={props.initialData.workspace.slug} />
      </Suspense>
      {props.initialData.canManage ? (
        <>
          <Section
            anchorId="run-history"
            disclosure={{}}
            tagline="Manage how long each factory keeps run content and request private exports of this workspace."
            title="Retention and exports"
          >
            {props.runHistory}
          </Section>
          <Section anchorId="maintenance" disclosure={{}} title="Maintenance">
            <MaintenanceIsland
              canManage
              workspaceId={props.initialData.workspace.id}
              workspaceName={props.initialData.workspace.name}
            />
          </Section>
        </>
      ) : null}
    </div>
  );
}

function WorkspaceCategory(props: SettingsServerShellProps) {
  return (
    <div className={categorySectionsClass}>
      <WorkspaceIdentityIsland initialData={props.initialData} />
      {props.workspaceFactories}
      <WorkspaceMemberSettings
        initialData={props.initialData}
        invitations={props.workspaceInvitations}
        setup={props.setupData}
      />
      {props.initialData.canManage && props.workspaceOAuthClients ? (
        <Suspense fallback={<SettingsSectionFallback label="workspace OAuth clients" />}>
          {props.workspaceOAuthClients}
        </Suspense>
      ) : null}
      <DangerActionsIsland initialData={props.initialData} />
    </div>
  );
}

function PersonalCategory(props: SettingsServerShellProps) {
  return (
    <div className={categorySectionsClass}>
      {props.workspaceProfile ? (
        <WorkspacePersonalProfile profile={props.workspaceProfile} />
      ) : null}
      {props.personalProviderAccess ? (
        <Suspense fallback={<SettingsSectionFallback label="provider access" />}>
          {props.personalProviderAccess}
        </Suspense>
      ) : null}
      {props.personalConnections ? (
        <Suspense fallback={<SettingsSectionFallback label="connected clients" />}>
          {props.personalConnections}
        </Suspense>
      ) : null}
    </div>
  );
}

function ActiveCategory(props: SettingsServerShellProps) {
  switch (props.category) {
    case "advanced":
      return <AdvancedCategory {...props} />;
    case "workspace":
      return <WorkspaceCategory {...props} />;
    case "personal":
      return <PersonalCategory {...props} />;
    default:
      return <IntegrationsCategory {...props} />;
  }
}

export function SettingsServerShell(props: SettingsServerShellProps) {
  const title = SETTINGS_CATEGORY_LINKS.find(({ id }) => id === props.category)?.label;
  return (
    <div className="min-h-full bg-sheet dark:bg-canvas">
      <div className="mx-auto max-w-[1080px] px-4 pt-4 pb-20 sm:px-8 sm:pt-7">
        {/* Below `lg` the category picker shares the title row (grid column 2);
            from `lg` the header spans both columns above the side rail. */}
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start lg:grid-cols-[176px_minmax(0,1fr)] lg:gap-x-8">
          <header className="col-start-1 row-start-1 mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 self-stretch border-b border-border pb-2 max-lg:content-center max-lg:items-center sm:mb-6 sm:pb-3 lg:col-span-2">
            <p aria-hidden="true" className="type-page-title lg:hidden">
              Settings
            </p>
            <h1 className="type-page-title max-lg:sr-only">{title}</h1>
            {props.category !== "personal" ? (
              <p className="type-secondary text-muted max-sm:hidden">
                Workspace {props.initialData.currentMember.role}
              </p>
            ) : null}
          </header>
          <PersonalSettingsNavigation key={props.initialData.workspace.id}>
            <FactoryManagementNavigation>
              <SettingsCategoryNav
                activeCategory={props.category}
                canManage={props.initialData.canManage}
                workspaceSlug={props.initialData.workspace.slug}
              />
              <div
                className="col-span-2 row-start-2 min-w-0 lg:col-span-1 lg:col-start-2"
                id="settings-sections"
              >
                <ActiveCategory {...props} />
              </div>
            </FactoryManagementNavigation>
          </PersonalSettingsNavigation>
        </div>
      </div>
    </div>
  );
}
