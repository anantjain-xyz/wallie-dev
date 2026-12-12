type QueryValue = boolean | number | string | undefined;

/** Session artifact-selection query parameters shared by routes and PR links. */
export const ARTIFACT_ID_PARAM = "artifactId";
export const ARTIFACT_VERSION_PARAM = "artifactVersion";
export const ARTIFACT_STAGE_PARAM = "artifactStage";

function withSearchParams(pathname: string, query?: Record<string, QueryValue>) {
  if (!query) {
    return pathname;
  }

  const params = new URLSearchParams();

  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) {
      continue;
    }

    params.set(key, String(value));
  }

  const serialized = params.toString();

  return serialized ? `${pathname}?${serialized}` : pathname;
}

export function workspaceBasePath(workspaceSlug: string) {
  return `/w/${workspaceSlug}`;
}

export function workspaceOnboardingPath(workspaceSlug: string) {
  return `${workspaceBasePath(workspaceSlug)}/onboarding`;
}

export function loginPath(next?: string) {
  return withSearchParams("/login", next ? { next } : undefined);
}

export function onboardingWorkspacePath() {
  return "/onboarding/workspace";
}

export function workspaceSessionsPath(workspaceSlug: string, query?: Record<string, QueryValue>) {
  return withSearchParams(`${workspaceBasePath(workspaceSlug)}/sessions`, query);
}

export function workspaceSessionDetailPath(
  workspaceSlug: string,
  sessionNumber: number | string,
  query?: Record<string, QueryValue>,
) {
  return withSearchParams(`${workspaceSessionsPath(workspaceSlug)}/${sessionNumber}`, query);
}

export function workspaceRunsPath(workspaceSlug: string, query?: Record<string, QueryValue>) {
  return withSearchParams(`${workspaceBasePath(workspaceSlug)}/runs`, query);
}

export function workspaceInboxPath(workspaceSlug: string, query?: Record<string, QueryValue>) {
  return withSearchParams(`${workspaceBasePath(workspaceSlug)}/inbox`, query);
}

export function workspaceRunDetailPath(
  workspaceSlug: string,
  runId: string,
  query?: { attempt?: number },
) {
  return withSearchParams(
    `${workspaceRunsPath(workspaceSlug)}/${encodeURIComponent(runId)}`,
    query,
  );
}

export function workspaceAnalyticsPath(workspaceSlug: string, query?: Record<string, QueryValue>) {
  return withSearchParams(`${workspaceBasePath(workspaceSlug)}/analytics`, query);
}

export function workspaceBenchmarksPath(workspaceSlug: string, query?: Record<string, QueryValue>) {
  return withSearchParams(`${workspaceBasePath(workspaceSlug)}/benchmarks`, query);
}

export function workspaceFailureGroupsPath(
  workspaceSlug: string,
  query?: Record<string, QueryValue>,
) {
  return withSearchParams(`${workspaceBasePath(workspaceSlug)}/failure-groups`, query);
}

export function workspaceFailureGroupPath(
  workspaceSlug: string,
  cohortId: string,
  query?: Record<string, QueryValue>,
) {
  return withSearchParams(
    `${workspaceFailureGroupsPath(workspaceSlug)}/${encodeURIComponent(cohortId)}`,
    query,
  );
}

export function workspaceImprovementsPath(
  workspaceSlug: string,
  query?: Record<string, QueryValue>,
) {
  return withSearchParams(`${workspaceBasePath(workspaceSlug)}/improvements`, query);
}

export function workspaceImprovementPath(
  workspaceSlug: string,
  proposalId: string,
  query?: Record<string, QueryValue>,
) {
  return withSearchParams(
    `${workspaceImprovementsPath(workspaceSlug)}/${encodeURIComponent(proposalId)}`,
    query,
  );
}

export function workspaceBenchmarkSuitePath(
  workspaceSlug: string,
  suiteId: string,
  query?: Record<string, QueryValue>,
) {
  return withSearchParams(
    `${workspaceBenchmarksPath(workspaceSlug)}/${encodeURIComponent(suiteId)}`,
    query,
  );
}

export function workspaceBenchmarkComparisonPath(
  workspaceSlug: string,
  suiteId: string,
  experimentId: string,
  query?: Record<string, QueryValue>,
) {
  return withSearchParams(
    `${workspaceBenchmarkSuitePath(workspaceSlug, suiteId)}/comparisons/${encodeURIComponent(experimentId)}`,
    query,
  );
}

export function workspaceBenchmarkTrialPath(
  workspaceSlug: string,
  suiteId: string,
  experimentId: string,
  trialId: string,
  query?: Record<string, QueryValue>,
) {
  return withSearchParams(
    `${workspaceBenchmarkComparisonPath(workspaceSlug, suiteId, experimentId)}/trials/${encodeURIComponent(trialId)}`,
    query,
  );
}

export function workspaceFactoryPath(workspaceSlug: string, query?: Record<string, QueryValue>) {
  return withSearchParams(`${workspaceBasePath(workspaceSlug)}/factory`, query);
}

export function workspaceContextPath(workspaceSlug: string, query?: Record<string, QueryValue>) {
  return withSearchParams(`${workspaceBasePath(workspaceSlug)}/context`, query);
}

export function workspaceMemoryPath(workspaceSlug: string, query?: Record<string, QueryValue>) {
  return withSearchParams(`${workspaceBasePath(workspaceSlug)}/memory`, query);
}

export function workspaceGovernancePath(workspaceSlug: string, query?: Record<string, QueryValue>) {
  return withSearchParams(`${workspaceBasePath(workspaceSlug)}/governance`, query);
}

/** Factory → Connectors: the resources that start sessions in the `factory` query param. */
export function workspaceConnectorsPath(
  workspaceSlug: string,
  query?: { factory?: string; connector?: string; slackResult?: string },
) {
  return withSearchParams(`${workspaceBasePath(workspaceSlug)}/connectors`, query);
}

/** Anchor of the Linear stage routing section on Factory → Connectors. */
export const FACTORY_LINEAR_STAGE_ROUTING_ANCHOR = "linear-stage-routing";

/** One factory's Linear stage routing (rework and landing stages), on its Connectors page. */
export function factoryLinearStageRoutingPath(workspaceSlug: string, factoryId: string) {
  return `${workspaceConnectorsPath(workspaceSlug, { factory: factoryId })}#${FACTORY_LINEAR_STAGE_ROUTING_ANCHOR}`;
}

/** Factory → Policies: execution and delivery policy drafts and the review-ready hold. */
export function workspacePoliciesPath(workspaceSlug: string, query?: { factory?: string }) {
  return withSearchParams(`${workspaceBasePath(workspaceSlug)}/policies`, query);
}

/** Section anchors on Factory → Policies. The page renders these ids; links use the helpers below. */
export const FACTORY_POLICIES_ANCHORS = {
  "execution-policy": "execution-policy",
  "delivery-policy": "delivery-policy",
  "review-ready-hold": "review-ready-hold",
  "run-retention": "run-retention",
} as const;

export type FactoryPoliciesSection = keyof typeof FACTORY_POLICIES_ANCHORS;

/** One section of one factory's Policies page. */
export function factoryPoliciesSectionPath(
  workspaceSlug: string,
  factoryId: string,
  section: FactoryPoliciesSection,
) {
  return `${workspacePoliciesPath(workspaceSlug, { factory: factoryId })}#${FACTORY_POLICIES_ANCHORS[section]}`;
}

/** One factory's run retention limits, on its Policies page. */
export function factoryRunRetentionPath(workspaceSlug: string, factoryId: string) {
  return factoryPoliciesSectionPath(workspaceSlug, factoryId, "run-retention");
}

/** One factory's delivery policy, on its Policies page. */
export function factoryDeliveryPolicyPath(workspaceSlug: string, factoryId: string) {
  return factoryPoliciesSectionPath(workspaceSlug, factoryId, "delivery-policy");
}

/** One factory's settings draft, or the workspace default factory's without `factoryId`. */
export function factorySettingsApiPath(workspaceId: string, factoryId?: string) {
  const workspace = `/api/workspaces/${encodeURIComponent(workspaceId)}`;
  return factoryId
    ? `${workspace}/factories/${encodeURIComponent(factoryId)}/definition/settings`
    : `${workspace}/factory-definition/settings`;
}

export function workspaceAgentsPath(workspaceSlug: string, query?: Record<string, QueryValue>) {
  return withSearchParams(`${workspaceBasePath(workspaceSlug)}/agents`, query);
}

export function workspaceAgentDetailPath(
  workspaceSlug: string,
  agentId: string,
  query?: Record<string, QueryValue>,
) {
  return withSearchParams(
    `${workspaceAgentsPath(workspaceSlug)}/${encodeURIComponent(agentId)}`,
    query,
  );
}

export function workspaceScorersPath(workspaceSlug: string, query?: Record<string, QueryValue>) {
  return withSearchParams(`${workspaceBasePath(workspaceSlug)}/scorers`, query);
}

export function workspaceScorerDetailPath(
  workspaceSlug: string,
  scorerId: string,
  query?: Record<string, QueryValue>,
) {
  return withSearchParams(
    `${workspaceScorersPath(workspaceSlug)}/${encodeURIComponent(scorerId)}`,
    query,
  );
}

export function workspaceSettingsPath(workspaceSlug: string, query?: Record<string, QueryValue>) {
  return withSearchParams(`${workspaceBasePath(workspaceSlug)}/settings`, query);
}

/** Pages of the Workspace area. `general` is the area's index page. */
export type WorkspaceAreaPage =
  | "general"
  | "members"
  | "factories"
  | "integrations"
  | "access"
  | "usage";

/** A Workspace area page: `/w/<slug>/workspace` for General, `/w/<slug>/workspace/<page>` otherwise. */
export function workspaceAreaPath(
  workspaceSlug: string,
  page: WorkspaceAreaPage = "general",
  query?: Record<string, QueryValue>,
) {
  const base = `${workspaceBasePath(workspaceSlug)}/workspace`;
  return withSearchParams(page === "general" ? base : `${base}/${page}`, query);
}

/*
 * Semantic Settings destinations.
 *
 * Call sites name what they want to reach (a workspace integration, a personal
 * section, a per-factory setting) instead of passing a raw `category` and hash
 * to `workspaceSettingsPath()`. Today every destination still lives on the
 * Settings page, so these helpers produce the existing `?category=…#anchor`
 * URLs byte for byte (pinned in `routes.test.ts`). When a destination moves,
 * only its helper changes.
 */

/** The `category` keys the Settings page understands (`advanced` is "Usage & retention"). */
export type SettingsCategoryKey = "integrations" | "workspace" | "advanced" | "personal";

type SettingsLinkOptions = {
  /**
   * Legacy form: omit `category` and rely on the Settings client hash router
   * to pick the category from the anchor. Kept only so existing links stay
   * byte-identical; new links should leave this unset.
   */
  viaHashRouter?: boolean;
};

function settingsDestinationPath(
  workspaceSlug: string,
  category: SettingsCategoryKey | undefined,
  anchor: string | undefined,
  query?: Record<string, QueryValue>,
) {
  const path = workspaceSettingsPath(workspaceSlug, { category, ...query });
  return anchor ? `${path}#${anchor}` : path;
}

/** A Settings category landing page, as the category nav and drawer link to it. */
export function settingsCategoryPath(workspaceSlug: string, category: SettingsCategoryKey) {
  return settingsDestinationPath(workspaceSlug, category, undefined);
}

// Workspace ------------------------------------------------------------------

export function workspaceGeneralPath(workspaceSlug: string) {
  return settingsDestinationPath(workspaceSlug, "workspace", "workspace");
}

export function workspaceMembersPath(workspaceSlug: string) {
  return settingsDestinationPath(workspaceSlug, "workspace", "members");
}

export function workspaceDangerZonePath(workspaceSlug: string) {
  return settingsDestinationPath(workspaceSlug, "workspace", "danger-zone");
}

export function workspaceFactoriesPath(workspaceSlug: string, factory?: string) {
  const path = workspaceSettingsPath(workspaceSlug, { category: "workspace", factory });
  return `${path}#${factory ? "factory-setup" : "factories"}`;
}

/** The factory list, keeping the selected factory (if any) in the query. */
export function workspaceFactoryListPath(workspaceSlug: string, factory?: string) {
  return settingsDestinationPath(workspaceSlug, "workspace", "factories", { factory });
}

/**
 * Human membership management for one active factory: the Members section of its Factory → Access
 * page. Old `?manageFactory=` Settings links forward here.
 */
export function workspaceFactoryMembersPath(workspaceSlug: string, factoryId: string) {
  return `${workspaceGovernancePath(workspaceSlug, { factory: factoryId })}#factory-members`;
}

/** An archived factory's restore panel in the workspace factory list. */
export function workspaceArchivedFactoryPath(workspaceSlug: string, factoryId: string) {
  return settingsDestinationPath(workspaceSlug, "workspace", "factory-management", {
    manageFactory: factoryId,
  });
}

/** One factory's row in the workspace factory list. */
export function workspaceFactoryRowPath(workspaceSlug: string, factoryId: string) {
  return settingsDestinationPath(workspaceSlug, "workspace", `factory-row-${factoryId}`);
}

type WorkspaceOAuthQuery = { afterOAuthClient?: string; afterOAuthGrant?: string };

/** Registered OAuth clients (workspace managers). */
export function workspaceOAuthClientsPath(workspaceSlug: string, query: WorkspaceOAuthQuery = {}) {
  return settingsDestinationPath(workspaceSlug, "workspace", "oauth-clients", {
    afterOAuthClient: query.afterOAuthClient,
    afterOAuthGrant: query.afterOAuthGrant,
  });
}

/** Workspace-wide app connections (OAuth grants). */
export function workspaceAppConnectionsPath(
  workspaceSlug: string,
  query: WorkspaceOAuthQuery = {},
) {
  return settingsDestinationPath(workspaceSlug, "workspace", "workspace-oauth-connections", {
    afterOAuthClient: query.afterOAuthClient,
    afterOAuthGrant: query.afterOAuthGrant,
  });
}

export type WorkspaceIntegrationsSection =
  | "github"
  | "repositories"
  | "linear"
  | "sandbox"
  | "workspace-secrets"
  | "verify-setup";

const WORKSPACE_INTEGRATIONS_ANCHORS = {
  github: "github",
  repositories: "repository",
  linear: "linear",
  sandbox: "sandbox",
  "workspace-secrets": "workspace-secrets",
  "verify-setup": "verify",
} as const satisfies Record<WorkspaceIntegrationsSection, string>;

/** Workspace integrations, optionally scrolled to one section. */
export function workspaceIntegrationsPath(
  workspaceSlug: string,
  section?: WorkspaceIntegrationsSection,
  options: SettingsLinkOptions & { factory?: string } = {},
) {
  return settingsDestinationPath(
    workspaceSlug,
    options.viaHashRouter ? undefined : "integrations",
    section ? WORKSPACE_INTEGRATIONS_ANCHORS[section] : undefined,
    { factory: options.factory },
  );
}

/**
 * Where the Codex connect flow returns. The Settings page opens Personal →
 * Provider access when it sees the `codex_connect` flash the flow appends.
 */
export function personalCodexConnectReturnPath(workspaceSlug: string) {
  return workspaceSettingsPath(workspaceSlug);
}

/** Where the GitHub App install callback returns outside onboarding. */
export function workspaceGitHubCallbackReturnPath(workspaceSlug: string, status: string) {
  return workspaceSettingsPath(workspaceSlug, { github: status });
}

export type WorkspaceUsageSection = "usage" | "retention-and-exports" | "maintenance";

const WORKSPACE_USAGE_ANCHORS = {
  usage: "usage",
  "retention-and-exports": "run-history",
  maintenance: "maintenance",
} as const satisfies Record<WorkspaceUsageSection, string>;

/** Workspace usage, data retention and exports, and maintenance. */
export function workspaceUsageAndRetentionPath(
  workspaceSlug: string,
  section: WorkspaceUsageSection = "usage",
) {
  return settingsDestinationPath(workspaceSlug, "advanced", WORKSPACE_USAGE_ANCHORS[section]);
}

// Personal -------------------------------------------------------------------

export type PersonalSettingsSection = "profile" | "provider-access" | "connected-apps";

const PERSONAL_SETTINGS_ANCHORS = {
  profile: "profile",
  "provider-access": "provider-access",
  "connected-apps": "connected-clients",
} as const satisfies Record<PersonalSettingsSection, string>;

/** The signed-in member's own settings. */
export function personalSettingsPath(
  workspaceSlug: string,
  section?: PersonalSettingsSection,
  query: { provider?: string; oauthView?: "history"; afterOAuthGrant?: string } = {},
) {
  return settingsDestinationPath(
    workspaceSlug,
    "personal",
    section ? PERSONAL_SETTINGS_ANCHORS[section] : undefined,
    {
      provider: query.provider,
      oauthView: query.oauthView,
      afterOAuthGrant: query.afterOAuthGrant,
    },
  );
}

export const PERSONAL_SLACK_ANCHOR = "slack-account";

/** Settings → Personal → Slack account, where a member links their own Slack identity. */
export function workspacePersonalSlackPath(workspaceSlug: string, slackResult?: string) {
  return settingsDestinationPath(workspaceSlug, "personal", PERSONAL_SLACK_ANCHOR, { slackResult });
}

/**
 * Where to fix a missing factory credential for a member-run session: personal
 * provider access, reached through the hash router from the Integrations URL.
 */
export function factoryCredentialSetupPath(workspaceSlug: string) {
  return settingsDestinationPath(workspaceSlug, "integrations", "provider-access");
}

// Per-factory destinations that currently live in Settings -------------------

export type FactorySettingsSection =
  | "delivery-policy"
  | "agent-runtime"
  | "execution-budgets"
  | "pipeline"
  | "default-factory";

const FACTORY_SETTINGS_ANCHORS = {
  "delivery-policy": "delivery-policy",
  "agent-runtime": "runtime",
  // Execution budgets live in the Agent runtime section; `coding-agent` is its alias anchor.
  "execution-budgets": "coding-agent",
  pipeline: "pipeline",
  "default-factory": "factory-configuration",
} as const satisfies Record<FactorySettingsSection, string>;

/** A per-factory setting that is still configured from Settings. */
export function factorySettingsPath(
  workspaceSlug: string,
  section: FactorySettingsSection,
  options: SettingsLinkOptions & { factory?: string } = {},
) {
  return settingsDestinationPath(
    workspaceSlug,
    options.viaHashRouter ? undefined : "integrations",
    FACTORY_SETTINGS_ANCHORS[section],
    { factory: options.factory },
  );
}

export function workspaceAutomationPreviewPath(
  workspaceSlug: string,
  query?: {
    factory?: string;
    automation?: string;
    revision?: string;
    afterId?: string;
    mode?: "new";
    historyBefore?: string;
    historyBeforeId?: string;
  },
) {
  return withSearchParams(`${workspaceSettingsPath(workspaceSlug)}/automations`, query);
}

export function factoryAutomationApiPath(
  workspaceId: string,
  factoryId: string,
  automationId?: string,
) {
  const base = `/api/workspaces/${encodeURIComponent(workspaceId)}/factories/${encodeURIComponent(factoryId)}/automations`;
  return automationId ? `${base}/${encodeURIComponent(automationId)}` : base;
}

export function automationDryRunApiPath(
  workspaceId: string,
  factoryId: string,
  automationId: string,
) {
  return `${factoryAutomationApiPath(workspaceId, factoryId, automationId)}/dry-run`;
}

export function workspaceWorkflowsPath(
  workspaceSlug: string,
  query?: { factory?: string; after?: string; q?: string },
) {
  return withSearchParams(`${workspaceBasePath(workspaceSlug)}/workflows`, query);
}

export function workspaceWorkflowDetailPath(
  workspaceSlug: string,
  workflowId: string,
  query: { factory: string; draft?: string },
) {
  return withSearchParams(
    `${workspaceWorkflowsPath(workspaceSlug)}/${encodeURIComponent(workflowId)}`,
    query,
  );
}

export function workflowInspectionApiPath(
  sessionId: string,
  query?: { runId?: string; cursor?: string },
) {
  return withSearchParams(
    `/api/sessions/${encodeURIComponent(sessionId)}/workflow-inspection`,
    query,
  );
}

export function workflowAuthoringApiPath(
  workspaceId: string,
  factoryId: string,
  workflowId?: string,
) {
  const list = `/api/workspaces/${encodeURIComponent(workspaceId)}/factories/${encodeURIComponent(factoryId)}/workflows`;
  return workflowId ? `${list}/${encodeURIComponent(workflowId)}` : list;
}

export function workspaceFactoryDefinitionPath(
  workspaceSlug: string,
  query?: {
    factory?: string;
    implementationAgent?: string;
    scorerRevision?: string;
    revision?: string;
    activation?: number;
    restoreFrom?: number;
    draft?: string;
    test?: string;
    reviewActivation?: number;
    capabilityRepository?: string;
  },
) {
  return withSearchParams(`${workspaceSettingsPath(workspaceSlug)}/factory-definition`, query);
}
