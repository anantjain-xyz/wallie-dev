// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, expect, it, vi } from "vitest";

import {
  automationDryRunResponseSchema,
  type AutomationDryRunEvent,
  type AutomationDryRunResponse,
} from "@/lib/factory-automations/dry-run-contracts";

import { AutomationDryRunPanel } from "./automation-dry-run-panel";

const id = (n: number) => `65900000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const target = { automationId: id(1), revisionId: id(2) };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const samples = fc.oneof(
  { weight: 2, arbitrary: fc.constant("schedule" as const) },
  { weight: 1, arbitrary: fc.constantFrom("pull-request" as const, "issue-state" as const) },
);
const events: Record<AutomationDryRunEvent["kind"], AutomationDryRunEvent> = {
  schedule: { kind: "schedule", scheduledFor: "2030-01-07T09:00:00Z" },
  "pull-request": {
    kind: "pull-request",
    repositoryId: id(3),
    action: "merged",
    baseBranch: "main",
  },
  "issue-state": { kind: "issue-state", stateId: "ready", teamId: null, projectId: null },
};
const assignments: fc.Arbitrary<AutomationDryRunResponse["assignment"]> = fc.oneof(
  fc.record({
    status: fc.constant("eligible" as const),
    agentName: fc.constantFrom("Release reviewer", "Planner"),
    workflowName: fc.constantFrom(null, "Release"),
    executionPolicyRevisionId: fc.constant(id(5)),
  }),
  fc.record({
    status: fc.constant("denied" as const),
    reason: fc.constantFrom(
      "invalid_assignment" as const,
      "authority_changing" as const,
      "archived" as const,
    ),
    message: fc.constantFrom("Select an available timezone for the schedule.", "Other"),
  }),
);

// Fix: ff0c2ff4 (#824)
it("reports only target eligibility for a schedule sample, and a match or mismatch for other events", async () => {
  await fc.assert(
    fc.asyncProperty(samples, fc.boolean(), assignments, async (kind, matched, assignment) => {
      cleanup();
      const decision = automationDryRunResponseSchema.parse({
        ...target,
        matched,
        checks: [{ field: "kind", actual: kind, expected: [kind], passed: matched }],
        budgetPayerMemberId: id(4),
        assignment,
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json(decision)),
      );
      const view = render(
        <AutomationDryRunPanel
          {...target}
          defaults={events[kind]}
          endpoint="/dry-run"
          repositories={[{ id: id(3), name: "example/app" }]}
          revisionLabel="Revision 1"
        />,
      );
      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", { name: /^(Check target eligibility|Test sample event)$/ }),
        );
      });
      const result = screen.getByRole("region", { name: "Dry run results" }).textContent;
      const eligibility =
        assignment.status === "eligible" ? "Target eligible" : "Target unavailable";
      expect(result).toContain(eligibility);
      if (kind === "schedule") expect(result).not.toMatch(/match/i);
      else expect(result).toContain(matched ? "Event matches" : "Event does not match");
      view.unmount();
    }),
    { numRuns: 30 },
  );
});
