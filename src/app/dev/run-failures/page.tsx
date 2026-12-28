import { notFound } from "next/navigation";

import { AppShell } from "@/components/app-shell/app-shell";
import { isProductionDeploy } from "@/env/deploy";
import { buildWallieSessionData } from "@/features/wallie/data";
import { InspectorPreview } from "./inspector-preview";
import { RetryPreview } from "./retry-preview";
import { RunFailuresPreview } from "./preview-client";
import { RunsListPreview } from "./runs-list-preview";
import { TranscriptPreview } from "./transcript-preview";

const now = "2026-11-08T14:00:00.000Z";
const workspace = { id: "failure-proof-workspace", name: "Wallie", slug: "proof" };
const scenarios = [
  {
    id: "configuration",
    title: "Configuration",
    category: "configuration",
    code: "sandbox_configuration",
  },
  { id: "agent-exit", title: "Agent exit", category: "agent_exit", code: "agent_exit" },
  { id: "timeout", title: "Timeout", category: "timeout", code: "timeout" },
  {
    id: "budget",
    title: "Execution budget",
    category: "budget",
    code: "budget",
  },
  {
    id: "publication",
    title: "Publication",
    category: "publication",
    code: "publication",
  },
  { id: "legacy", title: "Historical cause unavailable", category: null, code: null },
  {
    id: "success",
    runId: "aabc2336-e8ee-47d9-a502-579ce2a7b529",
    title: "Completed run with a test failure in activity",
    category: null,
    code: null,
  },
];

/** No run names a member, so each card shows what the recorded kind of requester reads as. */
const requesters: Record<string, { kind: string | null; serviceName?: string }> = {
  configuration: { kind: "service", serviceName: "Release automation" },
  "agent-exit": { kind: "service" },
  timeout: { kind: "human" },
  legacy: { kind: null },
};

/** Real run cards built from persisted row fixtures, without launching or retrying jobs. */
export default async function RunFailuresPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string }>;
}) {
  if (isProductionDeploy()) notFound();
  const { view } = await searchParams;
  const data = buildWallieSessionData({
    sessionGithubRepositoryId: null,
    memberIndex: new Map(),
    repository: null,
    requiresVercelSandbox: false,
    vercelSandboxConnection: {
      connected: true,
      lastValidationError: null,
      status: "connected",
    },
    runs: scenarios.map((scenario, index) => ({
      id: scenario.runId ?? scenario.id,
      attemptCount: index + 1,
      branch_name:
        scenario.id === "legacy"
          ? null
          : "wallie/build-ef32c4b9-637c-4c51-b194-479e95c01091-attempt-1",
      created_at: scenario.id === "success" ? now : "2026-11-08T13:59:00.000Z",
      cost_provenance: "unavailable",
      finished_at: "2026-11-08T14:30:38.000Z",
      input_tokens: null,
      output_tokens: null,
      total_cost_usd: null,
      token_provenance: "unavailable",
      usage_finalized_at: "2026-11-08T14:30:38.000Z",
      last_activity_at: "2026-11-08T14:30:38.000Z",
      model_name: "gpt-5.5",
      model_provider: "codex",
      requester_kind: (requesters[scenario.id] ?? { kind: "system" }).kind,
      requester_service_principal_id:
        requesters[scenario.id]?.kind === "service" ? `${scenario.id}-principal` : null,
      requesterServiceName: requesters[scenario.id]?.serviceName,
      run_type: "code",
      sandbox_id: scenario.id === "legacy" ? null : "i56plbdccneiebc713ycb",
      sandbox_provider: "e2b",
      started_at: now,
      stage_id: "build",
      stage_name: "Build",
      stage_slug: "build",
      status: scenario.id === "success" ? "success" : "error",
      triggered_by_member_id: null,
      updated_at: "2026-11-08T14:30:38.000Z",
    })),
    messages: scenarios.flatMap((scenario) => [
      {
        agent_run_id: scenario.runId ?? scenario.id,
        id: `${scenario.id}-progress`,
        kind: "worker_progress",
        message_md: "Tests failed on the first attempt; I’m checking the assertions.",
        created_at: "2026-11-08T14:05:00.000Z",
      },
      ...(scenario.id === "legacy"
        ? []
        : [
            {
              agent_run_id: scenario.runId ?? scenario.id,
              id: `${scenario.id}-diagnostic`,
              kind: "worker_error",
              message_md:
                scenario.id === "success"
                  ? "Tests failed during development; the agent fixed them before completing the run."
                  : "Provider request failed (403). Authorization: Bearer fixture-secret-that-must-stay-private; api_key=fixture-api-key-that-must-stay-private",
              created_at: "2026-11-08T14:25:00.000Z",
            },
          ]),
      ...(scenario.category && scenario.code
        ? [
            {
              agent_run_id: scenario.runId ?? scenario.id,
              id: `${scenario.id}-terminal`,
              kind: "run_failure",
              message_md: JSON.stringify({
                version: 1,
                category: scenario.category,
                code: scenario.code,
              }),
              created_at: "2026-11-08T14:30:38.000Z",
            },
          ]
        : []),
    ]),
  });
  return (
    <AppShell
      workspace={workspace}
      onboarding={null}
      pathnameOverride="/w/proof/sessions/42"
      viewerId="proof-viewer"
      viewerEmail="preview@example.com"
      viewerAvatarUrl={null}
      workspaceAvatarUrl={null}
    >
      {view === "inspector" || view === "canary-baseline" ? (
        <InspectorPreview canaryBaseline={view === "canary-baseline"} />
      ) : view === "runs" ? (
        <RunsListPreview />
      ) : view === "transcript" ? (
        <TranscriptPreview />
      ) : view === "retry" ? (
        <RetryPreview
          data={{
            ...data,
            runs: data.runs.filter((run) => run.id === "agent-exit"),
            loadedMessageRunIds: ["agent-exit"],
          }}
          initialNow={now}
        />
      ) : (
        <RunFailuresPreview
          runs={data.runs}
          initialNow={now}
          scenarios={Object.fromEntries(
            scenarios.map(({ id, runId, title }) => [runId ?? id, { id, title }]),
          )}
        />
      )}
    </AppShell>
  );
}
