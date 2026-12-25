// @vitest-environment jsdom

import { act, render } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { onboardingData } from "@/features/onboarding/fixtures";
import type { SettingsPageData } from "@/features/settings/data";
import { VerifySetupIsland } from "@/features/settings/islands/setup-usage-islands";
import { dispatchSettingsDataChanged } from "@/features/settings/settings-island-events";

vi.mock("@/features/settings/verify-setup-section", () => ({
  VerifySetupSection: ({ data }: { data: SettingsPageData }) => (
    <output data-workspace={data.workspace.id}>{data.workspace.name}</output>
  ),
}));

function settingsData(workspaceId: string): SettingsPageData {
  const data = onboardingData({ workspace: { id: workspaceId, name: "" } });
  return {
    ...data,
    latestSandboxCapabilityCheck: null,
    usage: {
      totalCostUsd: null,
      totalInputTokens: null,
      totalOutputTokens: null,
      totalRuns: 0,
      tokensUnavailable: false,
      costUnavailable: false,
      hasEstimatedTokens: false,
      hasEstimatedCost: false,
    },
    workspace: { ...data.workspace, avatarPath: null, avatarUrl: null },
    workspaceInvitations: [],
  };
}

type Side = "a" | "b";
type Step = { do: "change"; side: Side } | { do: "mount"; side: Side };

let runs = 0;

/**
 * Plays the steps in one document with an island for each of two workspaces. Every change writes a
 * numbered mark into its workspace's data; the result lists the marks each island ends up showing.
 */
function play(steps: Step[]) {
  // Changes are remembered per workspace for the document's lifetime, so each run has new ones.
  runs += 1;
  const ids = { a: `workspace-a-${runs}`, b: `workspace-b-${runs}` };
  const made: Record<Side, string[]> = { a: [], b: [] };
  const views: (() => void)[] = [];
  const mounted = new Set<Side>();
  try {
    steps.forEach((step, index) => {
      if (step.do === "mount") {
        if (mounted.has(step.side)) return;
        mounted.add(step.side);
        views.push(
          render(<VerifySetupIsland initialData={settingsData(ids[step.side])} />).unmount,
        );
        return;
      }
      const mark = `${step.side}${index}`;
      made[step.side].push(mark);
      act(() =>
        dispatchSettingsDataChanged(ids[step.side], (current) => ({
          ...current,
          workspace: { ...current.workspace, name: `${current.workspace.name}${mark} ` },
        })),
      );
    });
    const shown = (side: Side) =>
      (document.querySelector(`output[data-workspace="${ids[side]}"]`)?.textContent ?? "missing")
        .split(" ")
        .filter(Boolean);
    return { made, shown: { a: shown("a"), b: shown("b") } };
  } finally {
    for (const unmount of views) unmount();
  }
}

const side = fc.constantFrom<Side>("a", "b");
/** Both islands mount somewhere among the changes, or after the last one. */
const steps = fc
  .array(
    fc.oneof(
      { weight: 4, arbitrary: fc.record({ do: fc.constant("change" as const), side }) },
      { weight: 1, arbitrary: fc.record({ do: fc.constant("mount" as const), side }) },
    ),
    { maxLength: 14 },
  )
  .chain((list) =>
    fc.constantFrom<Step[]>(
      [...list, { do: "mount", side: "a" }, { do: "mount", side: "b" }],
      [...list, { do: "mount", side: "b" }, { do: "mount", side: "a" }],
    ),
  );

describe("Verify setup island", () => {
  // Fix: f789017e (#871)
  it("shows every settings change of its workspace once and in order, made before or after it mounted", () => {
    fc.assert(
      fc.property(steps, (list) => {
        const { made, shown } = play(list);
        for (const own of ["a", "b"] as const) {
          expect(shown[own].filter((mark) => mark.startsWith(own))).toEqual(made[own]);
        }
      }),
      { numRuns: 60 },
    );
  });

  // Fix: f789017e (#871)
  it("never shows a settings change of another workspace in the same document", () => {
    fc.assert(
      fc.property(steps, (list) => {
        const { shown } = play(list);
        for (const own of ["a", "b"] as const) {
          expect(shown[own].filter((mark) => !mark.startsWith(own))).toEqual([]);
        }
      }),
      { numRuns: 60 },
    );
  });
});
