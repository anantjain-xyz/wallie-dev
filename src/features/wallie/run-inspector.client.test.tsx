// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WorkspaceRunCatalogItem } from "@/features/wallie/run-catalog";
import type { RunCatalogRecovery } from "@/features/wallie/run-catalog-recovery";
import { RunInspector } from "@/features/wallie/run-inspector";
import type {
  RunInspectorArtifact,
  RunInspectorBudget,
  RunInspectorContext,
  RunInspectorExecutionProfile,
  RunInspectorRoutingDecision,
  RunInspectorSkills,
} from "@/features/wallie/run-inspector-data";
import { TranscriptList, TranscriptRow } from "@/features/wallie/run-transcript-row";
import { parseRunFailure } from "@/lib/pipeline/run-failure";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const now = "2026-11-14T20:00:00.000Z";
const workspaceId = "00000000-0000-4000-8000-000000000001";
const artifact: RunInspectorArtifact = {
  kind: "available",
  id: "00000000-0000-4000-8000-000000000005",
  stageSlug: "build",
  version: 2,
  href: "/w/wallie/sessions/42?artifactStage=build&artifactVersion=2&artifactId=00000000-0000-4000-8000-000000000005",
};
const recovery: RunCatalogRecovery = {
  metadataAvailable: true,
  queue: { state: "current", status: "success", attemptCount: 4, scheduledAt: null },
  publication: null,
  sourceRecoveryRequired: false,
  retryCheckpointAvailable: false,
  activity: { state: "unknown", observedAt: now, thresholdMs: 900_000 },
  worker: { state: "unobserved", deadlineAt: null, dispatchedAt: null, executionStartedAt: null },
};
const run: WorkspaceRunCatalogItem = {
  id: "00000000-0000-4000-8000-000000000002",
  factoryId: workspaceId,
  sessionId: "00000000-0000-4000-8000-000000000003",
  sessionNumber: 42,
  sessionTitle: "Build workspace run inspector",
  sessionRunHref: "/w/wallie/sessions/42#wallie-run-00000000-0000-4000-8000-000000000002",
  attemptCount: 4,
  stageOrdinal: 6,
  newerRunId: null,
  stageId: "00000000-0000-4000-8000-000000000004",
  stageName: "Build",
  modelProvider: "codex",
  modelName: "gpt-5",
  status: "success",
  interrupted: false,
  failure: null,
  createdAt: now,
  startedAt: now,
  finishedAt: now,
  lastActivityAt: now,
  usage: {
    inputTokens: null,
    outputTokens: null,
    totalCostUsd: null,
    tokenProvenance: "unavailable",
    costProvenance: "unavailable",
    finalized: true,
  },
  transcript: {
    expiredAt: null,
    hasEvents: true,
    captureEnded: true,
    captureInterrupted: false,
  },
  recovery,
};

const historicalDecision = {
  kind: "recorded",
  receipt: {
    factoryId: workspaceId,
    canManageFactory: true,
    taskClassName: "Original verification",
    decision: {
      version: 1,
      mode: "shadow",
      policyRevisionId: artifact.id,
      policyDigest: "a".repeat(64),
      taskClassSlug: "verify",
      taskClassId: run.stageId ?? null,
      ruleId: "00000000-0000-4000-8000-000000000016",
      initialReason: null,
      disposition: "selected",
      source: "primary",
      reason: "qualified",
      configuration: {
        modelKey: "openai/gpt-5.5",
        harness: "codex",
        workerRuntime: "workerd",
        agentId: run.id,
        definitionRevisionId: "00000000-0000-4000-8000-000000000019",
        qualificationId: run.sessionId,
        experimentId: "00000000-0000-4000-8000-000000000021",
        scorerRevisionId: "00000000-0000-4000-8000-000000000022",
      },
      benchmarkCandidateKey: "b".repeat(64),
    },
    benchmarkEvidence: {
      version: 1,
      experimentId: "00000000-0000-4000-8000-000000000021",
      candidateKey: "b".repeat(64),
      suite: {
        id: "00000000-0000-4000-8000-000000000023",
        revisionId: "00000000-0000-4000-8000-000000000024",
        purpose: "holdout",
        name: "Verification suite",
      },
      scorerRevisionId: "00000000-0000-4000-8000-000000000022",
      scorerName: "Release accuracy",
      taskClassName: "Original verification",
      definitionDigest: "c".repeat(64),
      replayPolicyRevisionId: "00000000-0000-4000-8000-000000000025",
      replayPolicyDigest: "d".repeat(64),
      ruleId: "00000000-0000-4000-8000-000000000016",
      capturedAt: now,
      qualityPassRateBps: 9_200,
      resolvedTrials: 12,
      measuredMeanCostUsd: "0.08",
      constraints: {
        qualityFloorBps: 8_000,
        minResolvedTrials: 5,
        maxMeanCostUsd: null,
        maxLatencyMs: null,
        minConfidenceBps: null,
      },
      p95WallLatencyMs: 1_506,
      isRecommended: true,
    },
  },
} satisfies RunInspectorRoutingDecision;

function show(
  changes: Partial<WorkspaceRunCatalogItem> = {},
  artifact: RunInspectorArtifact = { kind: "none" },
  skills: RunInspectorSkills = { kind: "unrecorded" },
  executionProfile?: RunInspectorExecutionProfile,
  routingDecision?: RunInspectorRoutingDecision,
  canOpenRoutingPolicy = false,
  options: {
    archivedFactory?: boolean;
    executionProfileAttempt?: number;
    frozenContext?: RunInspectorContext;
    newerRunHref?: string;
    returnTo?: { href: string; label: string };
    budget?: RunInspectorBudget;
  } = {},
) {
  return render(
    <RunInspector
      artifact={artifact}
      canOpenRoutingPolicy={canOpenRoutingPolicy}
      executionProfile={executionProfile}
      initialNow={now}
      names={{
        agents: { [run.id]: "Release agent" },
        members: {
          [run.sessionId]: "Riley · Member",
          [workspaceId]: "Morgan · Former member",
        },
        principals: {},
        promptRevisionNumber: 3,
      }}
      routingDecision={routingDecision}
      run={{ ...run, ...changes }}
      skills={skills}
      workspaceId={workspaceId}
      workspaceSlug="wallie"
      transcript={<p>Exact attempt activity</p>}
      {...options}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function usageTiles() {
  return within(screen.getByRole("list", { name: "What this attempt used" }));
}

function routingPanel() {
  const panel = screen.getByRole("heading", { name: "Routing decision" }).closest("section");
  if (!panel) throw new Error("Missing routing decision section.");
  return within(panel);
}

describe("RunInspector", () => {
  it("leads a failed attempt with why it stopped, before what it used", () => {
    show({
      status: "error",
      failure: parseRunFailure('{"version":1,"code":"agent_exit","category":"agent_exit"}'),
    });
    const why = screen.getByRole("heading", { name: "Why it stopped, and what to do next" });
    const whatHappened = screen.getByRole("heading", { name: "What happened" });
    expect(
      why.compareDocumentPosition(whatHappened) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      within(screen.getByRole("navigation", { name: "On this page" }))
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual([
      "Why it stopped, what next",
      "What happened",
      "Transcript",
      "Recorded configuration",
    ]);
  });

  it("keeps non-failure guidance after what the attempt used", () => {
    show({ recovery: { ...recovery, metadataAvailable: false } });
    const whatHappened = screen.getByRole("heading", { name: "What happened" });
    const next = screen.getByRole("heading", { name: "What to do next", level: 2 });
    expect(
      whatHappened.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("summarizes usage in one phone strip without turning unknown amounts into zero", () => {
    show({}, { kind: "none" }, undefined, undefined, undefined, false, {
      budget: { kind: "unrecorded" },
    });
    const strip = screen.getByRole("group", { name: "Attempt summary" });
    expect(strip.className).toContain("sm:hidden");
    const cells = within(strip)
      .getAllByRole("term")
      .map((term) => [term.textContent, term.nextElementSibling?.textContent]);
    expect(cells).toEqual([
      ["Duration", "0s"],
      ["Tokens", "Unavailable"],
      ["Cost", "Unavailable"],
      ["Tool calls", "Unavailable"],
    ]);
    expect(within(strip).queryByText("$0.00")).toBeNull();
  });

  it("folds the detail sections behind closed phone disclosures with one-line summaries", () => {
    const { container } = show(
      { transcript: { ...run.transcript, captureEnded: true } },
      { kind: "none" },
      undefined,
      undefined,
      undefined,
      false,
      { budget: { kind: "unrecorded" } },
    );
    const folds = [...container.querySelectorAll("details")];
    expect(folds.every((fold) => !fold.open)).toBe(true);
    expect(folds.map((fold) => fold.querySelector("summary")?.textContent)).toEqual([
      "What happened Started 14 Nov, 20:00 UTC",
      "Budget No budget pinned",
      "Transcript Capture ended",
      "Evidence Artifacts, screenshots, recordings",
      "Recorded configuration Not recorded",
    ]);
    expect(screen.getByText("Exact attempt activity").closest("details")).toBe(folds[2]);
    // The section headings stay in the outline; the fold only adds the phone summary row.
    expect(screen.getByRole("heading", { name: "Where the session’s budget went" })).toBeTruthy();
  });

  it("lets long tool output scroll inside its own block on phones", () => {
    render(
      <TranscriptList label="Run activity">
        <TranscriptRow
          code
          createdAt={now}
          label="Tool call · Bash"
          output
          text={"pnpm test ".repeat(20)}
        />
        <TranscriptRow createdAt={now} label="Progress" text="Plan approved." />
      </TranscriptList>,
    );
    const [tool, prose] = screen.getAllByRole("listitem").map((item) => item.querySelector("p")!);
    expect(tool?.className).toContain("max-sm:whitespace-pre");
    expect(tool?.className).toContain("max-sm:overflow-auto");
    expect(prose?.className).not.toContain("max-sm:whitespace-pre");
  });

  it("keeps the exact session and stopped run history without suggesting an archived retry", () => {
    show({ status: "error" }, undefined, undefined, undefined, undefined, false, {
      archivedFactory: true,
    });
    expect(screen.getByText(/Archived factory · Read-only run history/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open session #42" }).getAttribute("href")).toBe(
      run.sessionRunHref,
    );
    expect(screen.queryByText("Review before retrying")).toBeNull();
  });

  it("shows the original routing policy and exact frozen benchmark qualification", () => {
    show(
      { modelName: "actual-execution-model" },
      undefined,
      undefined,
      undefined,
      historicalDecision,
      true,
    );
    const routing = routingPanel();
    const { decision, benchmarkEvidence } = historicalDecision.receipt;
    expect(routing.getByText("Original verification")).toBeTruthy();
    expect(routing.getByText("Primary configuration")).toBeTruthy();
    expect(routing.getByText("Shadow only — not applied")).toBeTruthy();
    expect(routing.getByRole("heading", { name: "Would select" })).toBeTruthy();
    expect(routing.queryByText(decision.ruleId)).toBeNull();
    expect(routing.getByText("openai/gpt-5.5")).toBeTruthy();
    expect(routing.getByText("Release accuracy")).toBeTruthy();
    expect(routing.getByText("92%")).toBeTruthy();
    expect(screen.getByText(/actual-execution-model/)).toBeTruthy();
    expect(
      routing.getByRole("link", { name: "Open recorded policy revision" }).getAttribute("href"),
    ).toBe(`/w/wallie/definition?factory=${workspaceId}&revision=${decision.policyRevisionId}`);
    const href = routing
      .getByRole("link", { name: "Open exact comparison configuration" })
      .getAttribute("href");
    const link = new URL(href ?? "", "http://localhost");
    expect(link.pathname).toBe(
      `/w/wallie/benchmarks/${benchmarkEvidence.suite.id}/comparisons/${benchmarkEvidence.experimentId}`,
    );
    expect(Object.fromEntries(link.searchParams)).toEqual({
      factory: workspaceId,
      scorerRevisionId: benchmarkEvidence.scorerRevisionId,
      qualityFloorPercent: "80",
      minResolvedTrials: "5",
      routingCandidateKey: benchmarkEvidence.candidateKey,
    });
    expect(link.hash).toBe(`#frontier-configuration-${benchmarkEvidence.candidateKey}`);
  });

  it("shows a per-stage decision and why an escalated stage ran unrouted", () => {
    const { receipt } = historicalDecision;
    const stage = { id: "00000000-0000-4000-8000-000000000031", slug: "build" };
    show({}, undefined, undefined, undefined, {
      kind: "recorded",
      receipt: {
        ...receipt,
        benchmarkEvidence: null,
        stage,
        decision: {
          ...receipt.decision,
          taskClassSlug: "build",
          disposition: "escalated",
          source: null,
          reason: "threshold_not_met",
          configuration: null,
          benchmarkCandidateKey: null,
        },
      },
    });
    const routing = routingPanel();
    expect(routing.getByText("Policy decision for the build stage at admission.")).toBeTruthy();
    expect(routing.getByText("Not routed — escalated")).toBeTruthy();
    expect(routing.queryByText("Shadow only — not applied")).toBeNull();
    expect(routing.getByText("build stage · rule for class build")).toBeTruthy();
    expect(
      routing.getByText(
        "This stage ran unrouted, on its own stage runtime or the definition agent.",
      ),
    ).toBeTruthy();
    expect(routing.getByText("The benchmark did not meet the routing thresholds.")).toBeTruthy();
  });

  it("keeps a session-scoped shadow decision without a stage", () => {
    show({}, undefined, undefined, undefined, historicalDecision);
    const routing = routingPanel();
    expect(routing.queryByText(/stage · rule for class/)).toBeNull();
    expect(routing.queryByText("Not routed — escalated")).toBeNull();
    expect(routing.getByText("Shadow only — not applied")).toBeTruthy();
  });

  it("keeps benchmark links available to delegated factory managers", () => {
    show({}, undefined, undefined, undefined, historicalDecision);
    const routing = routingPanel();
    const { policyRevisionId } = historicalDecision.receipt.decision;
    expect(routing.queryByText(policyRevisionId)).toBeNull();
    expect(routing.queryByRole("link", { name: "Open recorded policy revision" })).toBeNull();
    expect(routing.getByRole("link", { name: "Open exact comparison configuration" })).toBeTruthy();
    expect(routing.getByRole("link", { name: "Open frozen suite revision" })).toBeTruthy();
  });

  it("shows the override actor and target alongside the original recommendation", () => {
    const { receipt } = historicalDecision;
    show({}, undefined, undefined, undefined, {
      kind: "recorded",
      receipt: {
        ...receipt,
        decision: { ...receipt.decision, mode: "active" },
        override: {
          actorMemberId: workspaceId,
          reason: "Use the approved backup for this one session.",
          target: "rule_fallback",
          configuration: { ...receipt.decision.configuration, modelKey: "openai/gpt-4.1" },
          benchmarkCandidateKey: "e".repeat(64),
          createdAt: run.startedAt ?? "2026-11-21T12:00:00.000Z",
        },
      },
    });
    const routing = routingPanel();
    expect(routing.getByText("Override recorded")).toBeTruthy();
    expect(routing.getByText("Use the approved backup for this one session.")).toBeTruthy();
    expect(routing.getByText("Morgan · Former member")).toBeTruthy();
    expect(routing.queryByText(workspaceId)).toBeNull();
    expect(routing.getByText("openai/gpt-4.1")).toBeTruthy();
    expect(routing.getByText("openai/gpt-5.5")).toBeTruthy();
    expect(routing.getByRole("link", { name: "Open exact comparison configuration" })).toBeTruthy();
  });

  it("says a canary baseline run used the earlier routing, and shows that configuration", () => {
    const { receipt } = historicalDecision;
    const stage = { id: "00000000-0000-4000-8000-000000000031", slug: "build" };
    const escalated = {
      ...receipt.decision,
      disposition: "escalated" as const,
      source: null,
      reason: "threshold_not_met" as const,
      configuration: null,
      benchmarkCandidateKey: null,
    };
    for (const changes of [
      {},
      { stage },
      { decision: escalated, benchmarkEvidence: null },
      { decision: escalated, benchmarkEvidence: null, stage },
    ]) {
      show({}, undefined, undefined, undefined, {
        kind: "recorded",
        receipt: { ...receipt, ...changes },
        canaryBaselineConfiguration: {
          ...receipt.decision.configuration,
          modelKey: "openai/gpt-4.1",
          harness: "opencode",
          workerRuntime: "node",
        },
      });
      const routing = routingPanel();
      expect(routing.getByText("Canary baseline")).toBeTruthy();
      expect(routing.queryByText("Shadow only — not applied")).toBeNull();
      expect(routing.queryByText(/not routed|unrouted/i)).toBeNull();
      const used = routing.getByRole("heading", { name: "Configuration used" }).parentElement!;
      expect(within(used).getByText("openai/gpt-4.1")).toBeTruthy();
      expect(within(used).getByText("Node.js")).toBeTruthy();
      expect(within(used).getByText("Release agent")).toBeTruthy();
      expect(within(used).queryByText("openai/gpt-5.5")).toBeNull();
      expect(Boolean(routing.queryByRole("heading", { name: "New policy would select" }))).toBe(
        !("decision" in changes),
      );
      cleanup();
    }
  });

  it("shows an override on a canary baseline run as applied", () => {
    const { receipt } = historicalDecision;
    show({}, undefined, undefined, undefined, {
      kind: "recorded",
      receipt: {
        ...receipt,
        override: {
          actorMemberId: workspaceId,
          reason: "Use the approved backup for this one session.",
          target: "rule_fallback",
          configuration: { ...receipt.decision.configuration, modelKey: "openai/gpt-4.1" },
          benchmarkCandidateKey: "e".repeat(64),
          createdAt: run.startedAt ?? "2026-11-21T12:00:00.000Z",
        },
      },
    });
    const routing = routingPanel();
    expect(routing.getByText("Override recorded")).toBeTruthy();
    expect(routing.queryByText("Shadow only — not applied")).toBeNull();
    expect(routing.getByRole("heading", { name: "Policy recommendation" })).toBeTruthy();
    expect(routing.getByText("openai/gpt-4.1")).toBeTruthy();
  });

  it("keeps the fallback reason visible when the reviewer cannot manage the factory", () => {
    const { receipt } = historicalDecision;
    show({}, undefined, undefined, undefined, {
      kind: "recorded",
      receipt: {
        ...receipt,
        canManageFactory: false,
        benchmarkEvidence: null,
        decision: {
          ...receipt.decision,
          source: "rule_fallback",
          initialReason: "credential_unavailable",
        },
      },
    });
    const routing = routingPanel();
    expect(routing.getByText("Rule fallback")).toBeTruthy();
    expect(routing.getByText("The required credential is unavailable.")).toBeTruthy();
    expect(routing.getByText(/Benchmark proposal details require permission/)).toBeTruthy();
    expect(routing.queryByText(receipt.decision.benchmarkCandidateKey)).toBeNull();
    expect(routing.queryByRole("link")).toBeNull();
  });

  it.each([
    ["unrecorded", "Not recorded"],
    ["unavailable", "Unavailable"],
  ] as const)("shows a clear %s routing state", (kind, message) => {
    show({}, undefined, undefined, undefined, { kind });
    const records = within(screen.getByRole("region", { name: "Recorded configuration" }));
    const routing = records.getByRole("rowheader", { name: "Routing decision" }).closest("tr");
    expect(routing?.id).toBe("routing-decision");
    expect(routing?.querySelector("td")?.textContent).toBe(message);
    expect(records.queryByRole("link", { name: "Routing decision" })).toBeNull();
  });

  it("consolidates gaps in recorded configuration without conflating them or losing anchors", () => {
    show(
      {},
      { kind: "none" },
      { kind: "unavailable" },
      { kind: "unrecorded" },
      { kind: "unrecorded" },
      false,
      { executionProfileAttempt: 2, frozenContext: { kind: "unavailable" } },
    );
    const records = within(screen.getByRole("region", { name: "Recorded configuration" }));
    expect(records.getAllByText("Unavailable")).toHaveLength(2);
    expect(records.getAllByText("Not recorded")).toHaveLength(2);
    expect(records.getByText("Frozen inputs").closest("tr")?.id).toBe("frozen-inputs");
    expect(records.getByText("Execution profile (job attempt 2)").closest("tr")?.id).toBe(
      "execution-profile",
    );
    expect(
      records.getByText("Skill revisions").closest("tr")?.querySelector("td")?.textContent,
    ).toBe("Unavailable");
    expect(screen.queryByRole("heading", { name: "Routing decision" })).toBeNull();
    expect(screen.getByText("No artifact was accepted.")).toBeTruthy();
  });

  it("names the Pi harness in a recorded execution profile", () => {
    show({ modelProvider: "pi" }, undefined, undefined, {
      kind: "recorded",
      profile: {
        provider: "pi",
        model: "openrouter/qwen",
        effort: null,
        maxTurns: null,
        sandboxProvider: "e2b",
        sandboxConnectionRevision: artifact.id,
        workerRuntime: "node",
        definitionRevisionId: null,
        factoryId: workspaceId,
        agentId: run.id,
        promptRevisionId: artifact.id,
        invokingMemberId: run.sessionId,
        triggeredByMemberId: workspaceId,
        authority: { kind: "human", memberId: workspaceId },
      },
    });
    expect(screen.getAllByText(/Pi · openrouter\/qwen/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/undefined/)).toBeNull();
  });

  it("displays the recorded execution profile for this attempt", () => {
    show({ modelName: "current-catalog-model" }, undefined, undefined, {
      kind: "recorded",
      profile: {
        provider: "claude-code",
        model: "claude-sonnet-4-5",
        effort: "high",
        maxTurns: 5,
        sandboxProvider: "e2b",
        sandboxConnectionRevision: artifact.id,
        workerRuntime: "workerd",
        definitionRevisionId: artifact.id,
        factoryId: workspaceId,
        agentId: run.id,
        promptRevisionId: artifact.id,
        invokingMemberId: run.sessionId,
        triggeredByMemberId: workspaceId,
        authority: { kind: "human", memberId: workspaceId },
      },
    });
    expect(screen.getByRole("heading", { name: "Execution profile" })).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "Recorded configuration" }))
        .getByRole("link", { name: "Execution profile" })
        .getAttribute("href"),
    ).toBe("#execution-profile");
    expect(screen.getByText("claude-sonnet-4-5")).toBeTruthy();
    expect(screen.getByText("Workerd")).toBeTruthy();
    const credentialOwner = screen.getByText("Credential owner").parentElement!;
    expect(within(credentialOwner).getByText("Morgan · Former member")).toBeTruthy();
    expect(screen.getByText("Release agent")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open prompt revision 3" }).getAttribute("href")).toBe(
      `/w/wallie/agents/${run.id}?factory=${workspaceId}&revision=${artifact.id}`,
    );
    const invokingMember = screen.getByText("Invoking member").parentElement!;
    expect(within(invokingMember).getByText("Riley · Member").closest("a")).toBeNull();
    const triggeringMember = screen.getByText("Triggered by").parentElement!;
    expect(within(triggeringMember).getByText("Morgan · Former member").closest("a")).toBeNull();
    expect(screen.queryByText(/current-catalog-model/)).toBeNull();
  });
  it("shows the durable attempt, source session and exact accepted artifact link", () => {
    const href = "/w/wallie/runs?status=error&cursor=opaque&factory=all";
    show({}, artifact, undefined, undefined, undefined, false, {
      returnTo: { href, label: "Back to filtered runs" },
    });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(run.sessionTitle);
    expect(screen.getByText("Build · Attempt 6")).toBeTruthy();
    expect(screen.queryByText(run.id)).toBeNull();
    const back = screen.getByRole("link", { name: "Back to filtered runs" });
    expect(back.getAttribute("href")).toBe(href);
    expect(back.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(screen.getByRole("link", { name: "Open session #42" }).getAttribute("href")).toBe(
      run.sessionRunHref,
    );
    expect(screen.getByRole("link", { name: "build · Version 2" }).getAttribute("href")).toBe(
      artifact.href,
    );
    expect(screen.getByText("Exact attempt activity")).toBeTruthy();
    expect(
      within(screen.getByRole("navigation", { name: "On this page" }))
        .getByRole("link", { name: "Transcript" })
        .getAttribute("href"),
    ).toBe("#run-transcript");
    expect(screen.getByRole("heading", { name: "Evidence" }).closest("section")?.id).toBe(
      "run-evidence",
    );
    expect(
      screen.getByRole("heading", {
        name: "Completed in 0s and produced build · Version 2.",
        level: 2,
      }),
    ).toBeTruthy();
    expect(
      within(usageTiles().getByText("Cost", { exact: true }).closest("li")!).getByText(
        "Unavailable",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("$0.00")).toBeNull();
  });

  it("loads only the accepted artifact when the run disclosure opens", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetch);
    show({}, artifact);

    // Visual proofs open with the inspector; artifact files stay on demand.
    const artifactCalls = () =>
      fetch.mock.calls.filter(([path]) => !String(path).includes("/validation-evidence"));
    const disclosure = screen.getByRole("button", { name: "Run artifacts" });
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(artifactCalls()).toEqual([]);

    fireEvent.click(disclosure);
    await waitFor(() => expect(artifactCalls()).toHaveLength(1));
    expect(fetch).toHaveBeenCalledWith(
      `/api/workspaces/${workspaceId}/runs/${run.id}/artifacts/stage_markdown/${artifact.id}`,
      expect.anything(),
    );
    expect(screen.getByText("Exact attempt activity")).toBeTruthy();
  });

  it("identifies each retained skill revision and its content digest", () => {
    const revisionId = "00000000-0000-4000-8000-000000000007";
    const digest = "a".repeat(64);
    show(
      {},
      { kind: "none" },
      {
        kind: "recorded",
        revisions: [
          {
            skillId: "00000000-0000-4000-8000-000000000006",
            name: "Check release evidence",
            revisionId,
            version: 2,
            contentSha256: digest,
            sourceKind: "repository",
          },
        ],
      },
    );
    expect(screen.getByRole("heading", { name: "Skill revisions" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Check release evidence" })).toBeTruthy();
    expect(screen.getByText("Revision 2 · Repository")).toBeTruthy();
    expect(screen.getByText(revisionId)).toBeTruthy();
    expect(screen.getByText(digest)).toBeTruthy();
  });

  it("distinguishes unrecorded skills from a recorded empty set", () => {
    const view = show();
    const records = within(screen.getByRole("region", { name: "Recorded configuration" }));
    const skills = records.getByText("Skill revisions").closest("tr");
    expect(skills?.querySelector("td")?.textContent).toBe("Not recorded");

    view.unmount();
    show({}, undefined, { kind: "recorded", revisions: [] });
    const recorded = within(screen.getByRole("region", { name: "Recorded configuration" }));
    expect(
      recorded.getByText("Skill revisions").closest("tr")?.querySelector("td")?.textContent,
    ).toBe("None included");
    expect(screen.queryByRole("heading", { name: "Skill revisions" })).toBeNull();
  });

  it("keeps cancellation visible even when a newer attempt exists", () => {
    const nextId = "00000000-0000-4000-8000-000000000006";
    const next = `/w/wallie/runs/${nextId}`;
    show(
      {
        status: "canceled",
        newerRunId: nextId,
        recovery: {
          ...recovery,
          queue: { state: "superseded", status: "running", attemptCount: 5, scheduledAt: now },
        },
      },
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      { newerRunHref: next },
    );
    expect(screen.getByLabelText("Canceled. Work was canceled.")).toBeTruthy();
    expect(screen.getByText("This attempt was canceled.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "A newer attempt exists" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open newer attempt" }).getAttribute("href")).toBe(
      next,
    );
    expect(screen.queryByLabelText("Running. Work is in progress.")).toBeNull();
  });

  it("shows safe failure cause and scheduled recovery without relabeling the failed attempt", () => {
    show({
      status: "error",
      failure: parseRunFailure('{"version":1,"code":"agent_exit","category":"agent_exit"}'),
      recovery: {
        ...recovery,
        queue: { state: "retry_scheduled", status: "queued", attemptCount: 4, scheduledAt: now },
      },
    });
    expect(screen.getByLabelText("Failed. Work stopped because of an error.")).toBeTruthy();
    expect(
      screen.getByText("The agent process exited unsuccessfully before completing the run."),
    ).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Retry scheduled" })).toBeTruthy();
    expect(screen.getByText(/Scheduled for/).querySelector("time")?.dateTime).toBe(now);
  });

  it("distinguishes pending publication from a retry", () => {
    show({
      status: "running",
      recovery: {
        ...recovery,
        publication: {
          status: "pending",
          deadlineAt: now,
          deadlineExpired: false,
          nextAttemptAt: now,
          attemptCount: 2,
          leaseExpiresAt: null,
        },
      },
    });
    expect(screen.getByRole("heading", { name: "Publishing saved output" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Review before retrying" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Open artifact" })).toBeNull();
  });

  it("states the limits of stale activity without claiming a stopped worker", () => {
    show({
      status: "running",
      finishedAt: null,
      recovery: { ...recovery, activity: { ...recovery.activity, state: "stale" } },
    });
    expect(screen.getByRole("heading", { name: "No recent activity" })).toBeTruthy();
    expect(screen.getByText(/does not confirm that the worker stopped/)).toBeTruthy();
  });

  it("keeps unrecorded attempt and artifact uncertainty explicit", () => {
    show({ attemptCount: null, recovery: null }, { kind: "unrecorded" });
    expect(screen.getByText("Build · Attempt 6")).toBeTruthy();
    expect(screen.getByText("An exact artifact link was not recorded for this run.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Recovery details unavailable" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Open artifact" })).toBeNull();
  });

  it("labels estimated partial usage separately from unavailable usage", () => {
    show({
      usage: {
        inputTokens: 100,
        outputTokens: 50,
        totalCostUsd: 0,
        tokenProvenance: "estimated",
        costProvenance: "estimated",
        finalized: false,
      },
    });
    expect(usageTiles().getByText("100 in · 50 out · estimated · Not final")).toBeTruthy();
    const cost = within(usageTiles().getByText("Cost", { exact: true }).closest("li")!);
    expect(cost.getByText("$0.00")).toBeTruthy();
    expect(cost.getByText("estimated · Not final")).toBeTruthy();
    expect(cost.queryByText("Unavailable")).toBeNull();
  });

  it("leads an interrupted attempt with its verdict, stall, budget and ranked next steps", () => {
    show(
      {
        status: "error",
        interrupted: true,
        failure: parseRunFailure('{"version":1,"code":"timeout","category":"timeout"}'),
        createdAt: "2026-11-14T18:56:00.000Z",
        startedAt: "2026-11-14T19:00:00.000Z",
        lastActivityAt: "2026-11-14T19:40:00.000Z",
        finishedAt: "2026-11-14T19:55:00.000Z",
        recovery: {
          ...recovery,
          queue: { state: "retry_scheduled", status: "queued", attemptCount: 4, scheduledAt: now },
        },
      },
      { kind: "none" },
      undefined,
      undefined,
      undefined,
      false,
      {
        budget: {
          kind: "recorded",
          policyRevision: 4,
          limits: {
            version: 1,
            maxRepairAttempts: 3,
            maxExecutionMs: 7_200_000,
            maxTotalTokens: null,
            maxCostUsd: null,
          },
          repairAttemptsUsed: 2,
          exhaustionCode: null,
          startedRuns: 2,
          usageFinal: true,
          elapsedMs: { total: 3_900_000, run: 3_300_000 },
          tokens: { total: 0, run: null, reportedRuns: 0, unreported: true },
          costUsd: { total: 0, run: null, reportedRuns: 0, unreported: true },
        },
      },
    );
    expect(
      screen.getByRole("heading", {
        name: "Interrupted after 55m 00s. A retry is scheduled for 14 Nov, 20:00 UTC.",
        level: 2,
      }),
    ).toBeTruthy();
    expect(
      screen.getByText("The run exceeded its time limit or stopped reporting activity."),
    ).toBeTruthy();
    expect(
      screen.getByText(/no activity was saved for the last 15m 00s, past the 15m stall limit/),
    ).toBeTruthy();
    const timeline = within(screen.getByRole("group", { name: "Timeline of this attempt" }));
    expect(timeline.getByText("40m 00s")).toBeTruthy();
    expect(timeline.getByText("No activity")).toBeTruthy();

    const budget = within(screen.getByRole("region", { name: "Where the session’s budget went" }));
    expect(budget.getByText("1h 5m of 2h")).toBeTruthy();
    expect(budget.getByText("55m left")).toBeTruthy();
    expect(budget.getByRole("img", { name: /Execution time used/ })).toBeTruthy();
    expect(budget.getByText("2 of 3")).toBeTruthy();
    expect(budget.getAllByText("unavailable")).toHaveLength(2);
    expect(budget.getByRole("link", { name: "Execution budgets" }).getAttribute("href")).toBe(
      "/w/wallie/workspace/integrations#runtime",
    );

    const next = within(screen.getByRole("list", { name: "What to do next" }));
    expect(
      next.getAllByRole("listitem").map((item) => item.querySelector("strong")?.textContent),
    ).toEqual([
      "Use the session’s recovery actions",
      "Check that a retry can finish in time",
      "See whether this is a pattern",
    ]);
    const similar = new URL(
      next.getByRole("link", { name: "Similar runs" }).getAttribute("href")!,
      "http://localhost",
    );
    expect(Object.fromEntries(similar.searchParams)).toEqual({
      status: "error",
      stageId: run.stageId,
      provider: "codex",
      factory: run.factoryId,
    });
    expect(screen.getByRole("link", { name: "Open session #42" }).className).toBe(
      "ui-button-primary",
    );
  });

  it("splits uncapped usage and shows remaining amounts only when they are exact", () => {
    const limits = {
      version: 1 as const,
      maxRepairAttempts: 3,
      maxExecutionMs: 7_200_000,
      maxTotalTokens: null,
      maxCostUsd: 10,
    };
    const recorded = {
      kind: "recorded" as const,
      policyRevision: 4,
      limits,
      repairAttemptsUsed: 0,
      exhaustionCode: null,
      startedRuns: 2,
      usageFinal: true,
      elapsedMs: { total: 600_000, run: 300_000 },
      tokens: { total: 600, run: 200, reportedRuns: 2, unreported: false },
      costUsd: { total: 4, run: 1, reportedRuns: 2, unreported: false },
    };
    const budgetRegion = () =>
      within(screen.getByRole("region", { name: "Where the session’s budget went" }));
    const view = show({}, undefined, undefined, undefined, undefined, false, {
      budget: recorded,
    });
    expect(budgetRegion().getByText("This attempt 200 · other runs 400")).toBeTruthy();
    expect(budgetRegion().getByText("$6.00 left")).toBeTruthy();
    view.unmount();

    const pending = show({}, undefined, undefined, undefined, undefined, false, {
      budget: { ...recorded, usageFinal: false },
    });
    expect(budgetRegion().getByText("Remaining unknown until usage is final")).toBeTruthy();
    expect(budgetRegion().queryByText(/\$6\.00 left/)).toBeNull();
    pending.unmount();

    // A finalized run with a reported provenance but no amount is left out of the total.
    const missing = show({}, undefined, undefined, undefined, undefined, false, {
      budget: { ...recorded, costUsd: { ...recorded.costUsd, reportedRuns: 1 } },
    });
    expect(budgetRegion().getByText("Remaining unknown: some usage is missing")).toBeTruthy();
    expect(budgetRegion().queryByText(/\$6\.00 left/)).toBeNull();
    missing.unmount();

    show({}, undefined, undefined, undefined, undefined, false, {
      budget: { ...recorded, exhaustionCode: "cost_limit_reached" },
    });
    expect(budgetRegion().getByText("Remaining not shown: a limit was reached")).toBeTruthy();
  });

  it("does not suggest a retry has room once a session limit was recorded", () => {
    show({ status: "error" }, undefined, undefined, undefined, undefined, false, {
      budget: {
        kind: "recorded",
        policyRevision: 4,
        limits: {
          version: 1,
          maxRepairAttempts: 3,
          maxExecutionMs: 7_200_000,
          maxTotalTokens: null,
          maxCostUsd: 10,
        },
        repairAttemptsUsed: 1,
        exhaustionCode: "cost_limit_reached",
        startedRuns: 2,
        usageFinal: true,
        elapsedMs: { total: 600_000, run: 300_000 },
        tokens: { total: 600, run: 200, reportedRuns: 2, unreported: false },
        costUsd: { total: 10, run: 4, reportedRuns: 2, unreported: false },
      },
    });
    const next = within(screen.getByRole("list", { name: "What to do next" }));
    expect(next.getByText("A session limit was reached")).toBeTruthy();
    expect(
      next.getByText(
        "Wallie recorded cost limit reached for this session. Time or repairs left do not mean a retry will run.",
      ),
    ).toBeTruthy();
    expect(next.queryByText("Check that a retry can finish in time")).toBeNull();
    expect(next.queryByText(/are left in this session/)).toBeNull();
  });

  it("says why a budget is missing instead of drawing empty limits", () => {
    show({}, undefined, undefined, undefined, undefined, false, {
      budget: { kind: "unrecorded" },
    });
    expect(screen.getByText("No execution budget was pinned to this session.")).toBeTruthy();
    expect(screen.queryByRole("img", { name: /Execution time used/ })).toBeNull();
  });
});
