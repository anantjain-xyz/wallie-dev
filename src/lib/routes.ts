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

export const PERSONAL_SLACK_ANCHOR = "slack-account";

/** Settings → Personal → Slack account, where a member links their own Slack identity. */
export function workspacePersonalSlackPath(workspaceSlug: string, slackResult?: string) {
  return `${workspaceSettingsPath(workspaceSlug, { category: "personal", slackResult })}#${PERSONAL_SLACK_ANCHOR}`;
}

export function workspaceFactoriesPath(workspaceSlug: string, factory?: string) {
  const path = workspaceSettingsPath(workspaceSlug, { category: "workspace", factory });
  return `${path}#${factory ? "factory-setup" : "factories"}`;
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
