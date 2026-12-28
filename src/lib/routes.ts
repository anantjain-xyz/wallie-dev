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

/** /login serves both entries. Sign-up only changes the copy: email OTP creates new accounts. */
export type AuthEntryMode = "signin" | "signup";

export function signupPath(next?: string) {
  return withSearchParams("/login", { mode: "signup", next: next || undefined });
}

/** The entry a sign-in form came from, so a retry shows the same one with `params` added. */
export function authEntryPath(next: string, mode: AuthEntryMode, params: Record<string, string>) {
  const basePath = mode === "signup" ? signupPath(next) : loginPath(next);
  const separator = basePath.includes("?") ? "&" : "?";
  return `${basePath}${separator}${new URLSearchParams(params).toString()}`;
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

/** The member's default bot ("Wallie"). The segment is `/wallie`; in code the noun is `bot`. */
export function workspaceBotPath(workspaceSlug: string) {
  return `${workspaceBasePath(workspaceSlug)}/wallie`;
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

/** Factory → Policies: execution and delivery policy drafts and the review-ready hold. */
export function workspacePoliciesPath(workspaceSlug: string, query?: { factory?: string }) {
  return withSearchParams(`${workspaceBasePath(workspaceSlug)}/policies`, query);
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
 * Semantic destinations for what used to live on the Settings page.
 *
 * Call sites name what they want to reach (a workspace integration, a personal
 * section, a per-factory setting) instead of building a URL. Settings is
 * personal only; workspace sections live in the Workspace area and per-factory
 * ones under Factory. When a destination moves, only its helper changes (pinned
 * in `routes.test.ts`). Old Settings URLs and anchors are forwarded by the table
 * in `src/features/settings/settings-section-homes.ts`, which is built from these.
 */

function withAnchor(path: string, anchor: string | undefined) {
  return anchor ? `${path}#${anchor}` : path;
}

// Workspace ------------------------------------------------------------------

export function workspaceGeneralPath(workspaceSlug: string) {
  return withAnchor(workspaceAreaPath(workspaceSlug, "general"), "workspace");
}

export function workspaceMembersPath(workspaceSlug: string) {
  return withAnchor(workspaceAreaPath(workspaceSlug, "members"), "members");
}

export function workspaceDangerZonePath(workspaceSlug: string) {
  return withAnchor(workspaceAreaPath(workspaceSlug, "general"), "danger-zone");
}

/** The factory list, or one factory's setup panel in it. */
export function workspaceFactoriesPath(workspaceSlug: string, factory?: string) {
  return withAnchor(
    workspaceAreaPath(workspaceSlug, "factories", { factory }),
    factory ? "factory-setup" : "factories",
  );
}

/** The factory list, keeping the selected factory (if any) in the query. */
export function workspaceFactoryListPath(workspaceSlug: string, factory?: string) {
  return withAnchor(workspaceAreaPath(workspaceSlug, "factories", { factory }), "factories");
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
  return withAnchor(
    workspaceAreaPath(workspaceSlug, "factories", { manageFactory: factoryId }),
    "factory-management",
  );
}

/** One factory's row in the workspace factory list. */
export function workspaceFactoryRowPath(workspaceSlug: string, factoryId: string) {
  return withAnchor(workspaceAreaPath(workspaceSlug, "factories"), `factory-row-${factoryId}`);
}

type WorkspaceOAuthQuery = { afterOAuthClient?: string; afterOAuthGrant?: string };

/** Registered OAuth clients (workspace managers). */
export function workspaceOAuthClientsPath(workspaceSlug: string, query: WorkspaceOAuthQuery = {}) {
  return withAnchor(workspaceAreaPath(workspaceSlug, "access", query), "oauth-clients");
}

/** Workspace-wide app connections (OAuth grants). */
export function workspaceAppConnectionsPath(
  workspaceSlug: string,
  query: WorkspaceOAuthQuery = {},
) {
  return withAnchor(
    workspaceAreaPath(workspaceSlug, "access", query),
    "workspace-oauth-connections",
  );
}

export type WorkspaceIntegrationsSection =
  | "github"
  | "repositories"
  | "linear"
  | "sandbox"
  | "run-concurrency"
  | "workspace-secrets"
  | "verify-setup";

const WORKSPACE_INTEGRATIONS_ANCHORS = {
  github: "github",
  repositories: "repository",
  linear: "linear",
  sandbox: "sandbox",
  "run-concurrency": "run-concurrency",
  "workspace-secrets": "workspace-secrets",
  "verify-setup": "verify",
} as const satisfies Record<WorkspaceIntegrationsSection, string>;

/** Workspace → Integrations, optionally scrolled to one section. */
export function workspaceIntegrationsPath(
  workspaceSlug: string,
  section?: WorkspaceIntegrationsSection,
  options: { factory?: string } = {},
) {
  return withAnchor(
    workspaceAreaPath(workspaceSlug, "integrations", { factory: options.factory }),
    section ? WORKSPACE_INTEGRATIONS_ANCHORS[section] : undefined,
  );
}

/**
 * Where the Codex connect flow returns. Settings opens Provider access when it
 * sees the `codex_connect` flash the flow appends.
 */
export function personalCodexConnectReturnPath(workspaceSlug: string) {
  return workspaceSettingsPath(workspaceSlug);
}

/** Where the GitHub App install callback returns outside onboarding. */
export function workspaceGitHubCallbackReturnPath(
  workspaceSlug: string,
  status: string,
  reason?: string,
) {
  return workspaceAreaPath(workspaceSlug, "integrations", { github: status, reason });
}

export type WorkspaceUsageSection = "usage" | "bot-spending" | "run-exports" | "maintenance";

/** Workspace usage, run exports, and maintenance. Run retention is per factory, on Policies. */
export function workspaceUsageAndRetentionPath(
  workspaceSlug: string,
  section: WorkspaceUsageSection = "usage",
) {
  return withAnchor(workspaceAreaPath(workspaceSlug, "usage"), section);
}

// Personal -------------------------------------------------------------------

export type PersonalSettingsSection =
  | "profile"
  | "provider-access"
  | "connected-apps"
  | "leave-workspace";

const PERSONAL_SETTINGS_ANCHORS = {
  profile: "profile",
  "provider-access": "provider-access",
  "connected-apps": "connected-clients",
  "leave-workspace": "leave-workspace",
} as const satisfies Record<PersonalSettingsSection, string>;

/** The signed-in member's own settings: the whole Settings page. */
export function personalSettingsPath(
  workspaceSlug: string,
  section?: PersonalSettingsSection,
  query: { provider?: string; oauthView?: "history"; afterOAuthGrant?: string } = {},
) {
  return withAnchor(
    workspaceSettingsPath(workspaceSlug, {
      provider: query.provider,
      oauthView: query.oauthView,
      afterOAuthGrant: query.afterOAuthGrant,
    }),
    section ? PERSONAL_SETTINGS_ANCHORS[section] : undefined,
  );
}

export const PERSONAL_SLACK_ANCHOR = "slack-account";

/** Settings → Slack account, where a member links their own Slack identity. */
export function workspacePersonalSlackPath(workspaceSlug: string, slackResult?: string) {
  return withAnchor(workspaceSettingsPath(workspaceSlug, { slackResult }), PERSONAL_SLACK_ANCHOR);
}

/** Where to fix a missing factory credential for a member-run session: personal provider access. */
export function factoryCredentialSetupPath(workspaceSlug: string) {
  return personalSettingsPath(workspaceSlug, "provider-access");
}

// Default-factory editors still shown in Workspace → Integrations -------------

export type FactorySettingsSection =
  | "delivery-policy"
  | "agent-runtime"
  | "execution-budgets"
  | "default-factory";

const FACTORY_SETTINGS_ANCHORS = {
  "delivery-policy": "delivery-policy",
  "agent-runtime": "runtime",
  // Execution budgets are edited in the Agent runtime section.
  "execution-budgets": "runtime",
  "default-factory": "factory-configuration",
} as const satisfies Record<FactorySettingsSection, string>;

/**
 * A default-factory editor that has not moved under Factory yet. They sit in
 * Workspace → Integrations, where they also edit the workspace-wide policies of
 * a workspace without a factory definition.
 */
export function factorySettingsPath(
  workspaceSlug: string,
  section: FactorySettingsSection,
  options: { factory?: string } = {},
) {
  return withAnchor(
    workspaceAreaPath(workspaceSlug, "integrations", { factory: options.factory }),
    FACTORY_SETTINGS_ANCHORS[section],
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
  return withSearchParams(`${workspaceBasePath(workspaceSlug)}/automations`, query);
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
  query?: { factory: string; draft?: string },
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
  return withSearchParams(`${workspaceBasePath(workspaceSlug)}/definition`, query);
}
