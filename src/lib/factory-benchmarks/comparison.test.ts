import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

import { listBenchmarkComparisonsAwaitingScores, readBenchmarkFrontier } from "./comparison";
import { benchmarkFrontierQuerySchema } from "./frontier-contracts";

const id = (slot: number) => `62100000-0000-4000-8000-${String(slot).padStart(12, "0")}`;
const experimentId = id(4);
const scorerRevisionId = id(8);
const candidateKey = "a".repeat(64);
const scope = { workspaceId: id(1), factoryId: id(2), actorUserId: id(3), experimentId };
const scopeArgs = {
  p_workspace_id: scope.workspaceId,
  p_factory_id: scope.factoryId,
  p_actor_user_id: scope.actorUserId,
  p_experiment_id: experimentId,
};

function setup(serve: () => Response) {
  const rpc = vi.fn<(name: string, args: unknown) => Response>(serve);
  const admin = createClient<Database>("https://factory.test", "writer", {
    auth: { persistSession: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        return rpc(url.pathname.split("/").at(-1) ?? "", JSON.parse(String(init?.body)));
      },
    },
  });
  return { admin, rpc };
}

describe("readBenchmarkFrontier", () => {
  it("sends the actor, exact constraints and cursor", async () => {
    const scorer = { id: scorerRevisionId, scorerId: id(14), revisionNumber: 2, name: "Rubric" };
    const frontier = {
      experimentId,
      snapshotAt: "2026-11-21T14:00:00.123456+00:00",
      suite: { id: id(9), revisionId: id(10), revisionNumber: 2, name: "Frozen suite" },
      policy: {
        revision: "measured-or-priced-usd-v2",
        qualityFloorBps: 8501,
        minimumResolved: 3,
        costBasis: "execution_plus_selected_judge",
      },
      scorer,
      scorers: [scorer],
      cohort: {
        plannedTrialCount: 4,
        eligibleTrialCount: 0,
        excludedTrialCount: 4,
        eligibleSlotCount: 0,
        taskRevisionCount: 0,
        repetitions: 2,
      },
      candidateCount: 2,
      frontierCount: 0,
      recommendation: {
        status: "unavailable",
        reason: "no_eligible_trials",
        candidates: [],
        candidateCount: 0,
        meanCostUsd: null,
        passRateBps: null,
        costProvenance: null,
      },
      items: [],
      nextCursor: null,
    };
    const { admin, rpc } = setup(() => Response.json(frontier));
    const query = benchmarkFrontierQuerySchema.parse({
      scorerRevisionId,
      afterCandidateKey: candidateKey,
      qualityFloorBps: "8501",
      minResolvedTrials: "3",
      limit: "16",
    });

    await expect(readBenchmarkFrontier({ ...scope, admin }, query)).resolves.toEqual(frontier);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("read_factory_benchmark_frontier", {
      ...scopeArgs,
      p_scorer_revision_id: scorerRevisionId,
      p_after_candidate_key: candidateKey,
      p_quality_floor_bps: 8501,
      p_min_resolved_trials: 3,
      p_limit: 16,
    });
  });

  it("applies the default policy and reports a caller who is not a factory manager", async () => {
    const { admin, rpc } = setup(() => Response.json({ code: "42501" }, { status: 403 }));

    await expect(
      readBenchmarkFrontier({ ...scope, admin }, benchmarkFrontierQuerySchema.parse({})),
    ).rejects.toMatchObject({ name: "BenchmarkComparisonError", status: 403 });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("read_factory_benchmark_frontier", {
      ...scopeArgs,
      p_quality_floor_bps: 8000,
      p_min_resolved_trials: 2,
      p_limit: 50,
    });
  });

  it.each([{ qualityFloorBps: "10001" }, { minResolvedTrials: "1" }])(
    "rejects the out-of-range constraint %o",
    (query) => {
      expect(benchmarkFrontierQuerySchema.safeParse(query).success).toBe(false);
    },
  );
});

describe("listBenchmarkComparisonsAwaitingScores", () => {
  it("asks for the actor and returns the comparisons that still wait", async () => {
    const { admin, rpc } = setup(() => Response.json([experimentId]));
    await expect(
      listBenchmarkComparisonsAwaitingScores({ ...scope, admin }, [experimentId, id(5)]),
    ).resolves.toEqual(new Set([experimentId]));
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "list_factory_benchmark_comparisons_awaiting_scores",
      {
        p_workspace_id: scope.workspaceId,
        p_factory_id: scope.factoryId,
        p_actor_user_id: scope.actorUserId,
        p_experiment_ids: [experimentId, id(5)],
      },
    );
  });
});
