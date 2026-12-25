// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import type { FactoryEditorDocument } from "@/lib/factory-definitions/editor-contracts";
import { routingDecisionReasonLabels } from "@/lib/model-routing/decision-contracts";

import { FactoryRoutingPreview } from "./routing-preview";

const id = (n: number) => `56500000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const digest = "d".repeat(64);
const draft = {
  id: id(10),
  digest,
  source: {
    stages: [{ id: id(20), slug: "plan", name: "Plan" }],
    modelRouting: { version: 2, taskClasses: [], rules: [], onUnmatched: { kind: "escalate" } },
  },
} as unknown as FactoryEditorDocument;

const common = { version: 1, taskClassSlug: "plan", taskClassId: null, ruleId: null };
const selected = {
  ...common,
  disposition: "selected",
  reason: "qualified",
  configuration: {
    agentId: id(1),
    definitionRevisionId: id(2),
    experimentId: id(3),
    qualificationId: id(4),
    modelKey: "openai/gpt-5.5",
    harness: "codex",
    workerRuntime: "node",
  },
  benchmarkCandidateKey: "a".repeat(64),
};
const reasons = Object.keys(routingDecisionReasonLabels).filter((reason) => reason !== "qualified");
/** The two reasons that mean no rule names the stage. */
const withoutRule = ["unmatched_class", "no_rule"];

const decisions = [
  ...reasons.map((reason) => ({
    outcome: `escalated for ${reason}`,
    decision: {
      ...common,
      disposition: "escalated",
      source: null,
      reason,
      initialReason: null,
      configuration: null,
      benchmarkCandidateKey: null,
    },
    heading: withoutRule.includes(reason) ? "No rule for this stage" : "Escalated",
  })),
  ...["primary", "rule_fallback", "unmatched_fallback"].map((source) => ({
    outcome: `selected from ${source}`,
    decision: { ...selected, source, initialReason: null },
    heading: expect.stringMatching(/ selected$/),
  })),
];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Fix: 57ca27dd (#1022)
it.each(decisions.map(({ outcome, ...expected }) => [outcome, expected] as const))(
  "heads a per-stage decision %s as unruled only without a rule, and Escalated only when a rule escalated",
  async (_outcome, { decision, heading }) => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ draftId: draft.id, draftDigest: digest, decision }),
    );
    render(
      <FactoryRoutingPreview
        activationNumber={1}
        api="/api/definition"
        disabled={false}
        disabledReason={null}
        draft={draft}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Preview routing" }));
    expect((await screen.findByRole("heading", { level: 4 })).textContent).toEqual(heading);
  },
);
