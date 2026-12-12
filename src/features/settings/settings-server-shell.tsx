import { Suspense, type ReactNode } from "react";

import type {
  SettingsInitialData,
  SettingsSetupData,
  SettingsWorkspaceProfile,
  WorkspaceInvitationsSnapshot,
  WorkspaceUsageData,
} from "@/features/settings/data";
import {
  FactorySettingsPanel,
  FactorySettingsProvider,
} from "@/features/settings/factory-settings";
import { VerifySetupIsland } from "@/features/settings/islands/advanced-islands";
import {
  GithubIntegrationIsland,
  RuntimeIntegrationIsland,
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
  AdvancedCategory,
  categorySectionsClass,
  completeSettingsData,
  CONNECTION_DETAIL_ANCHORS,
  SettingsSectionError,
  SettingsSectionFallback,
  settle,
  WorkspaceConnectionDetails,
} from "@/features/settings/settings-shared-sections";
import { Section } from "@/features/settings/settings-ui";
import {
  WorkspaceMemberSettings,
  WorkspacePersonalProfile,
} from "@/features/settings/workspace-member-settings";
import { workspaceFactoryDefinitionPath } from "@/lib/routes";

export { SettingsSectionError, SettingsSectionFallback };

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

const INTEGRATION_DETAIL_ANCHORS = [
  "factory-configuration",
  "pipeline",
  "delivery-policy",
  "runtime",
  "verify",
];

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
          <WorkspaceConnectionDetails
            initialData={props.initialData}
            linearStageRouting={props.linearStageRouting}
            setupData={props.setupData}
          />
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
