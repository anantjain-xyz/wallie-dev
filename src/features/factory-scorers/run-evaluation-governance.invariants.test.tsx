import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { RunScore } from "@/lib/factory-evaluations/score-trend-contracts";

import { loadRunEvaluationGovernance, RunEvaluationControls } from "./run-evaluation-governance";

const mocks = vi.hoisted(() => ({ pause: vi.fn(), revisions: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/lib/factory-evaluations/scorer-governance", () => ({
  readEvaluationReview: async () => null,
  readScorerPause: mocks.pause,
  readScorerReevaluations: async () => null,
}));
vi.mock("@/lib/factory-scorers/service", () => ({ listFactoryScorerRevisions: mocks.revisions }));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadWorkspaceFactoryOptions: async () => [{ id: "factory", status: "active", canManage: true }],
}));

const scope = { workspaceId: "workspace", factoryId: "factory" };
const receipt = {
  attempt_id: "attempt",
  evidence_availability: "available",
  job_id: "job",
  run_id: "run",
} as NonNullable<RunScore["receipt"]>;
const pinnedRevision = 2;
const score = {
  scorer_id: "scorer",
  scorer_revision_id: "revision-2",
  scorer_revision_number: pinnedRevision,
} as RunScore;

type Loaded = Parameters<typeof loadRunEvaluationGovernance>[0];

async function section() {
  const data = await loadRunEvaluationGovernance({
    supabase: {} as Loaded["supabase"],
    scope,
    workspaceSlug: "paper",
    score,
    receipt,
    query: {},
  });
  return renderToStaticMarkup(
    <RunEvaluationControls
      data={data}
      receipt={receipt}
      scope={scope}
      visibleJobIds={new Set()}
      workspaceSlug="paper"
    />,
  );
}

describe("re-evaluation controls", () => {
  it("offer a re-evaluation or state a fact about the scorer only when the reads behind it succeeded", async () => {
    // null: the read failed.
    const paused = fc.constantFrom(true, false, null);
    const newestRevision = fc.constantFrom(pinnedRevision, pinnedRevision + 1, null);
    await fc.assert(
      fc.asyncProperty(paused, newestRevision, async (isPaused, newest) => {
        mocks.pause.mockImplementation(async () => {
          if (isPaused === null) throw new Error("pause state unread");
          return { paused: isPaused };
        });
        mocks.revisions.mockImplementation(async () => {
          if (newest === null) throw new Error("revisions unread");
          return {
            nextBeforeRevisionNumber: null,
            revisions: [{ id: `revision-${newest}`, revision_number: newest }],
          };
        });
        const html = await section();
        const shown = {
          "Resume this scorer to admit a re-evaluation.": isPaused === true,
          "Can’t re-evaluate: the scorer’s pause state is unavailable.": isPaused === null,
          "Newer rubric revisions are unavailable.": isPaused === false && newest === null,
          "No newer rubric revisions are available on this page.":
            isPaused === false && newest === pinnedRevision,
          "Queue re-evaluation": isPaused === false && newest === pinnedRevision + 1,
        };
        for (const [text, expected] of Object.entries(shown))
          expect(html.includes(text), text).toBe(expected);
      }),
      {
        examples: [
          [null, 3],
          [false, null],
        ],
      },
    );
  });
});
