// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { FactorySemanticDiff } from "@/features/factory-definition/semantic-diff";
import type { CompiledFactoryDefinition } from "@/lib/factory-definitions/compiler";
import { modelRoutingPolicySchema } from "@/lib/model-routing/contracts";

const fixtureId = (n: number) => `56700000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function bundle(version: 1 | 2) {
  return {
    schemaVersion: 1,
    kind: "serial",
    stages: [],
    modelRouting: modelRoutingPolicySchema.parse({
      version,
      taskClasses: [{ id: fixtureId(1), slug: "plan", name: "Plan" }],
      rules: [],
      onUnmatched: { kind: "escalate" },
    }),
  } as unknown as CompiledFactoryDefinition;
}

afterEach(cleanup);

describe("routing policy diff", () => {
  it("shows a change from one decision per session to one per stage", () => {
    render(<FactorySemanticDiff after={bundle(2)} before={bundle(1)} references={{}} />);
    expect(screen.getByText("Routing decisions: one per stage, by stage slug")).toBeVisible();
    expect(screen.getByText("Stages without a rule: run unrouted")).toBeVisible();
    // The version 1 side keeps its original lines.
    expect(screen.getByText("Unmatched tasks: Escalate")).toBeVisible();
    expect(screen.getAllByText("Plan · plan")).toHaveLength(2);
  });
});
