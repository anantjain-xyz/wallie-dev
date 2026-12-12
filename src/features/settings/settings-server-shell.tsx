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
import {
  DangerActionsIsland,
  WorkspaceIdentityIsland,
} from "@/features/settings/islands/workspace-islands";
import type { SettingsCategory } from "@/features/settings/settings-categories";
import { SettingsFrame } from "@/features/settings/settings-frame";
import { OmitSettingsOutline } from "@/features/settings/settings-outline";
import {
  SETTINGS_SECTION_LIST_SPACING,
  SettingsSectionPlaceholders,
} from "@/features/settings/settings-section-skeleton";
import { Section, UsageSummary } from "@/features/settings/settings-ui";
import { WorkspaceConcurrencySection } from "@/features/settings/workspace-concurrency-section";
import {
  WorkspaceMemberSettings,
  WorkspacePersonalProfile,
} from "@/features/settings/workspace-member-settings";
import { factorySettingsPath, workspaceFactoryDefinitionPath } from "@/lib/routes";

// Top-level section headers, whether the section is plain or collapsible (`Section` with
// `disclosure` puts its header inside a `<details>`).
const categorySectionsClass = `${SETTINGS_SECTION_LIST_SPACING} [&>section>.settings-section-header]:items-center [&>section>.settings-section-header]:border-b-0 [&>section>.settings-section-header]:pb-0 [&>section>.settings-section-header]:mb-3 [&>section>header_p]:max-w-[72ch] [&>section>details>.settings-section-header]:items-center [&>section>details>.settings-section-header]:border-b-0 [&>section>details>.settings-section-header]:pb-0 [&>section>details>.settings-section-header]:mb-3 [&>section>details>header_p]:max-w-[72ch]`;

type SettingsServerShellProps = {
  category: SettingsCategory;
  defaultFactory?: Promise<{ id: string; name: string } | undefined>;
  initialData: SettingsInitialData;
  /** Per-factory Linear stage routing, rendered inside the Linear section. */
  linearStageRouting?: ReactNode;
  personalConnections?: ReactNode;
  personalProviderAccess?: ReactNode;
  personalSlack?: ReactNode;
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

const CONNECTION_DETAIL_ANCHORS = [
  "repository",
  "linear",
  "sandbox",
  "run-concurrency",
  "workspace-secrets",
];
const INTEGRATION_DETAIL_ANCHORS = [
  "factory-configuration",
  "pipeline",
  "delivery-policy",
  "runtime",
  "verify",
];

/**
 * Holds the place of the sections behind one Suspense boundary: one placeholder per
 * section, each about its loaded height, so the page does not jump when they stream in.
 */
export function SettingsSectionFallback({
  anchors,
  label,
}: {
  anchors: readonly string[];
  label: string;
}) {
  return (
    <div
      aria-busy="true"
      aria-label={`Loading ${label}`}
      className={SETTINGS_SECTION_LIST_SPACING}
      role="status"
    >
      <SettingsSectionPlaceholders anchors={anchors} />
    </div>
  );
}

/** Replaces sections whose data failed to load, and drops them from the outline. */
export function SettingsSectionError({
  label,
  minHeight = "min-h-52",
  omitAnchors = [],
}: {
  label: string;
  minHeight?: string;
  omitAnchors?: readonly string[];
}) {
  return (
    <section
      className={`${minHeight} rounded-content border border-danger/20 bg-danger-soft p-5 text-danger`}
      role="alert"
    >
      <OmitSettingsOutline ids={omitAnchors} />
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
    return (
      <SettingsSectionError
        label="Integration details"
        minHeight="min-h-96"
        omitAnchors={CONNECTION_DETAIL_ANCHORS}
      />
    );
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
    return (
      <SettingsSectionError
        label="Factory configuration and setup checks"
        omitAnchors={INTEGRATION_DETAIL_ANCHORS}
      />
    );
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
        defaultFactoryName={factoryName}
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
          fallback={
            <SettingsSectionFallback
              anchors={CONNECTION_DETAIL_ANCHORS}
              label="integration details"
            />
          }
        >
          <WorkspaceConnectionDetails {...props} />
        </Suspense>
        <Suspense
          fallback={
            <SettingsSectionFallback
              anchors={INTEGRATION_DETAIL_ANCHORS}
              label="default factory configuration and setup checks"
            />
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
    return <SettingsSectionError label="Usage" omitAnchors={["usage"]} />;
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
      <Suspense fallback={<SettingsSectionFallback anchors={["usage"]} label="usage" />}>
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
  const omitted = [
    ...(props.workspaceFactories ? [] : ["factories"]),
    ...(props.workspaceOAuthClients ? [] : ["oauth-clients", "workspace-oauth-connections"]),
  ];
  return (
    <div className={categorySectionsClass}>
      <OmitSettingsOutline ids={omitted} />
      <WorkspaceIdentityIsland initialData={props.initialData} />
      {props.workspaceFactories}
      <WorkspaceMemberSettings
        initialData={props.initialData}
        invitations={props.workspaceInvitations}
        setup={props.setupData}
      />
      {props.initialData.canManage && props.workspaceOAuthClients ? (
        <Suspense
          fallback={
            <SettingsSectionFallback
              anchors={["oauth-clients", "workspace-oauth-connections"]}
              label="workspace OAuth clients"
            />
          }
        >
          {props.workspaceOAuthClients}
        </Suspense>
      ) : null}
      <DangerActionsIsland initialData={props.initialData} />
    </div>
  );
}

function PersonalCategory(props: SettingsServerShellProps) {
  const omitted = [
    ...(props.workspaceProfile ? [] : ["profile"]),
    ...(props.personalProviderAccess ? [] : ["provider-access"]),
    ...(props.personalSlack ? [] : ["slack-account"]),
    ...(props.personalConnections ? [] : ["connected-clients"]),
  ];
  return (
    <div className={categorySectionsClass}>
      <OmitSettingsOutline ids={omitted} />
      {props.workspaceProfile ? (
        <WorkspacePersonalProfile profile={props.workspaceProfile} />
      ) : null}
      {props.personalProviderAccess ? (
        <Suspense
          fallback={
            <SettingsSectionFallback anchors={["provider-access"]} label="provider access" />
          }
        >
          {props.personalProviderAccess}
        </Suspense>
      ) : null}
      {props.personalSlack ? (
        <Suspense
          fallback={<SettingsSectionFallback anchors={["slack-account"]} label="Slack account" />}
        >
          {props.personalSlack}
        </Suspense>
      ) : null}
      {props.personalConnections ? (
        <Suspense
          fallback={
            <SettingsSectionFallback anchors={["connected-clients"]} label="connected clients" />
          }
        >
          {props.personalConnections}
        </Suspense>
      ) : null}
    </div>
  );
}

/**
 * The active category's sections: the content column of the Settings page. The route
 * renders the frame around it from its layout, outside the loading boundary.
 */
export function SettingsCategorySections(props: SettingsServerShellProps) {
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

/** The whole Settings page, frame included, for renders outside the route (fixtures). */
export function SettingsServerShell(props: SettingsServerShellProps) {
  return (
    <SettingsFrame
      canManage={props.initialData.canManage}
      category={props.category}
      role={props.initialData.currentMember.role}
      workspaceId={props.initialData.workspace.id}
      workspaceSlug={props.initialData.workspace.slug}
    >
      <SettingsCategorySections {...props} />
    </SettingsFrame>
  );
}
