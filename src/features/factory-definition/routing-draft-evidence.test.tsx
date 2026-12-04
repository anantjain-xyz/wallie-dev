// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { RoutingDraftEvidencePanel } from "@/features/factory-definition/routing-draft-evidence";
import {
  routingDraftEvidenceSchema,
  type RoutingDraftEvidence,
} from "@/lib/model-routing/draft-contracts";

const fixtureId = (n: number) => `56400000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const evidence = routingDraftEvidenceSchema.parse({
  version: 1,
  experimentId: fixtureId(1),
  candidateKey: "a".repeat(64),
  suite: { id: fixtureId(2), revisionId: fixtureId(3), purpose: "holdout", name: "Delivery" },
  scorerRevisionId: fixtureId(4),
  scorerName: "Delivery scorer",
  taskClassName: "Plan",
  definitionDigest: "c".repeat(64),
  replayPolicyRevisionId: fixtureId(5),
  replayPolicyDigest: "b".repeat(64),
  ruleId: fixtureId(6),
  capturedAt: "2026-12-03T10:00:00Z",
  qualityPassRateBps: 9_000,
  resolvedTrials: 5,
  constraints: {
    qualityFloorBps: 8_000,
    minResolvedTrials: 5,
    maxMeanCostUsd: null,
    maxLatencyMs: null,
    minConfidenceBps: null,
  },
  p95WallLatencyMs: null,
  isRecommended: true,
  measuredMeanCostUsd: "0.08",
});

function renderPanel(receipt: RoutingDraftEvidence) {
  render(<RoutingDraftEvidencePanel receipts={[receipt]} workspaceSlug="acme" />);
}

afterEach(cleanup);

describe("routing draft evidence", () => {
  it("names the stage whose trials a per-stage receipt counts", () => {
    renderPanel({ ...evidence, evidenceStageSlug: "plan" });
    expect(screen.getByText(/counts only trials captured from the plan stage/)).toBeVisible();
    expect(screen.getByText("Evidence stage")).toBeVisible();
  });

  it("keeps a whole-comparison receipt without a stage", () => {
    renderPanel(evidence);
    expect(screen.queryByText(/captured from the/)).toBeNull();
    expect(screen.queryByText("Evidence stage")).toBeNull();
  });

  it("shows one titled section per rule's receipt", () => {
    render(
      <RoutingDraftEvidencePanel
        receipts={[
          { ...evidence, evidenceStageSlug: "plan" },
          {
            ...evidence,
            ruleId: fixtureId(7),
            taskClassName: "Build",
            qualityPassRateBps: 10_000,
            evidenceStageSlug: "build",
          },
        ]}
        workspaceSlug="acme"
      />,
    );
    const plan = screen.getByRole("region", { name: "Plan evidence" });
    const build = screen.getByRole("region", { name: "Build evidence" });
    expect(within(plan).getByRole("heading", { name: "Plan" })).toBeVisible();
    expect(within(plan).getByText(/captured from the plan stage/)).toBeVisible();
    expect(within(build).getByText("100%")).toBeVisible();
    expect(within(build).getByText(/captured from the build stage/)).toBeVisible();
  });

  it("renders nothing without a receipt", () => {
    render(<RoutingDraftEvidencePanel receipts={[]} workspaceSlug="acme" />);
    expect(screen.queryByText("Routing draft evidence")).toBeNull();
  });
});
