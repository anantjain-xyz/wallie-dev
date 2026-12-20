import Link from "next/link";
import { Suspense, type ReactNode } from "react";

import { githubReturnFeedback } from "@/features/github/connection-presentation";
import { GitHubDisconnectForm } from "@/features/github/github-disconnect-form";
import type {
  SettingsInitialData,
  SettingsPageData,
  SettingsSetupData,
  WorkspaceUsageData,
} from "@/features/settings/data";
import { BotSpendSection } from "@/features/settings/bot-spend-section-lazy";
import { DefaultDeliveryPolicy } from "@/features/settings/default-delivery-policy";
import {
  FactorySettingsPanel,
  FactorySettingsProvider,
} from "@/features/settings/factory-settings";
import {
  GithubIntegrationIsland,
  LinearIntegrationIsland,
  MaintenanceIsland,
  RepositoryIntegrationIsland,
  RunExportsIsland,
  RuntimeIntegrationIsland,
  VercelIntegrationIsland,
  VerifySetupIsland,
  WorkspaceSecretsIntegrationIsland,
} from "@/features/settings/islands/settings-islands-lazy";
import { OmitSettingsOutline } from "@/features/settings/settings-outline";
import {
  SETTINGS_SECTION_LIST_SPACING,
  SettingsSectionPlaceholders,
} from "@/features/settings/settings-section-skeleton";
import { Section, UsageSummary } from "@/features/settings/settings-ui";
import { WorkspaceConcurrencySection } from "@/features/settings/workspace-concurrency-section";
import { FACTORY_LINEAR_STAGE_ROUTING_ANCHOR } from "@/lib/factory-section-routes";
import {
  factorySettingsPath,
  workspaceConnectorsPath,
  workspaceFactoryDefinitionPath,
  workspacePoliciesPath,
} from "@/lib/routes";

/*
 * Section groups the Workspace area pages (`/w/<slug>/workspace/...`) render, and the
 * shared section chrome Settings uses too. Kept apart from the Settings frame so a
 * Workspace page does not load the Settings rail and outline.
 */

// Top-level section headers, whether the section is plain or collapsible (`Section` with
// `disclosure` puts its header inside a `<details>`).
export const categorySectionsClass = `${SETTINGS_SECTION_LIST_SPACING} [&>section>.settings-section-header]:items-center [&>section>.settings-section-header]:border-b-0 [&>section>.settings-section-header]:pb-0 [&>section>.settings-section-header]:mb-3 [&>section>header_p]:max-w-[72ch] [&>section>details>.settings-section-header]:items-center [&>section>details>.settings-section-header]:border-b-0 [&>section>details>.settings-section-header]:pb-0 [&>section>details>.settings-section-header]:mb-3 [&>section>details>header_p]:max-w-[72ch]`;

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

export function completeSettingsData(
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

export async function settle<T>(
  promise: Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false }> {
  try {
    return { ok: true, value: await promise };
  } catch {
    return { ok: false };
  }
}

export const CONNECTION_DETAIL_ANCHORS = [
  "repository",
  "linear",
  "sandbox",
  "run-concurrency",
  "workspace-secrets",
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

/** Repositories, Linear, Sandbox connections, Run concurrency and Workspace secrets. */
export async function WorkspaceConnectionDetails({
  initialData,
  setupData,
}: {
  initialData: SettingsInitialData;
  setupData: Promise<SettingsSetupData>;
}) {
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
      <LinearIntegrationIsland
        initialData={data}
        stageRoutingHref={`${workspaceConnectorsPath(data.workspace.slug)}#${FACTORY_LINEAR_STAGE_ROUTING_ANCHOR}`}
      />
      <VercelIntegrationIsland initialData={data} />
      <WorkspaceConcurrencySection canManage={data.canManage} workspaceId={data.workspace.id} />
      <WorkspaceSecretsIntegrationIsland initialData={data} />
    </>
  );
}

const DEFAULT_FACTORY_DETAIL_ANCHORS = [
  "verify",
  "factory-configuration",
  "delivery-policy",
  "runtime",
];

type DefaultFactory = { id: string; name: string } | undefined;

/**
 * Verify setup (workspace readiness), then the default factory's agent runtime and, for a
 * workspace without a factory definition, its workspace-wide delivery policy. Those are still
 * the only editors for that case, so they stay here, with the default factory's status panel
 * that reports their saves, until they move under Factory. With a definition, delivery policy
 * is edited on Factory → Policies. The pipeline is edited in Runtime & Releases.
 */
async function DefaultFactoryDetails({
  defaultFactory,
  initialData,
  setupData,
}: {
  defaultFactory: Promise<DefaultFactory>;
  initialData: SettingsInitialData;
  setupData: Promise<SettingsSetupData>;
}) {
  const setup = await settle(setupData);
  if (!setup.ok) {
    return (
      <SettingsSectionError
        label="Setup checks and default factory configuration"
        omitAnchors={DEFAULT_FACTORY_DETAIL_ANCHORS}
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
      <VerifySetupIsland
        defaultFactoryId={factory?.id}
        defaultFactoryName={factoryName}
        initialData={data}
        pipelineRecoveryHref={editorHref ? `${editorHref}#factory-setup` : undefined}
      />
      <Section
        anchorId="factory-configuration"
        disclosure={{ summary: factoryName }}
        tagline={`${factoryName ? `${factoryName} is the workspace default.` : "These settings apply to the default factory."} Its delivery policy and agent runtime are edited here until they move to the factory’s own pages.${data.canManage ? " Review, test and publish drafts in Factory." : ""}`}
        title="Default factory"
      >
        <FactorySettingsPanel defaultFactoryId={factory?.id} workspaceSlug={data.workspace.slug} />
      </Section>
      <DefaultDeliveryPolicy
        canManage={data.canManage}
        livePipelineId={data.pipeline?.id}
        workspaceId={data.workspace.id}
      />
      <RuntimeIntegrationIsland
        defaultFactoryId={factory?.id}
        defaultFactoryName={factoryName}
        initialData={data}
      />
    </>
  );
}

/**
 * Workspace → Integrations: GitHub, the shared connections, Verify setup, and the default
 * factory's editors that have not moved under Factory yet.
 */
export function WorkspaceIntegrationsSections({
  defaultFactory,
  githubLinkExisting,
  githubReason,
  githubStatus,
  initialData,
  setupData,
}: {
  defaultFactory: Promise<DefaultFactory>;
  /** Server-rendered "Link it" picker, offered while this workspace has no installation. */
  githubLinkExisting?: ReactNode;
  githubReason: string | null;
  githubStatus: string | null;
  initialData: SettingsInitialData;
  setupData: Promise<SettingsSetupData>;
}) {
  const { canManage, github, workspace } = initialData;
  return (
    <FactorySettingsProvider canManage={canManage} key={workspace.id} workspaceId={workspace.id}>
      <GithubIntegrationIsland
        canManage={canManage}
        disconnectForm={canManage ? <GitHubDisconnectForm workspaceId={workspace.id} /> : null}
        github={github}
        initialFeedback={
          githubStatus
            ? githubReturnFeedback(githubStatus, github.installation, githubReason)
            : null
        }
        linkExistingForm={githubLinkExisting}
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
        <WorkspaceConnectionDetails initialData={initialData} setupData={setupData} />
      </Suspense>
      <Suspense
        fallback={
          <SettingsSectionFallback
            anchors={DEFAULT_FACTORY_DETAIL_ANCHORS}
            label="setup checks and default factory configuration"
          />
        }
      >
        <DefaultFactoryDetails
          defaultFactory={defaultFactory}
          initialData={initialData}
          setupData={setupData}
        />
      </Suspense>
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

/** Usage for everyone; run exports and maintenance for workspace managers. */
export function WorkspaceUsageSections(props: {
  initialData: SettingsInitialData;
  usage: Promise<WorkspaceUsageData>;
}) {
  const { canManage, workspace } = props.initialData;
  return (
    <div className={categorySectionsClass}>
      <Suspense fallback={<SettingsSectionFallback anchors={["usage"]} label="usage" />}>
        <UsageSection usage={props.usage} workspaceSlug={workspace.slug} />
      </Suspense>
      <BotSpendSection workspaceId={workspace.id} />
      {canManage ? (
        <>
          <Section
            anchorId="run-exports"
            disclosure={{}}
            tagline={
              <>
                Request private exports of this workspace’s retained run history. Each factory sets
                how long it keeps run content in{" "}
                <Link
                  className="text-accent underline underline-offset-4"
                  href={`${workspacePoliciesPath(workspace.slug)}#run-retention`}
                  prefetch={false}
                >
                  Factory → Policies
                </Link>
                .
              </>
            }
            title="Run exports"
          >
            <RunExportsIsland workspaceId={workspace.id} />
          </Section>
          <Section anchorId="maintenance" disclosure={{}} title="Maintenance">
            <MaintenanceIsland
              canManage
              workspaceId={workspace.id}
              workspaceName={workspace.name}
            />
          </Section>
        </>
      ) : null}
    </div>
  );
}
