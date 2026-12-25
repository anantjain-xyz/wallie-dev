import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { Constants, type Enums } from "@/lib/supabase/database.types";

import { mapAgentRunRow, normalizeWallieRuns } from "./data";

type Status = Enums<"agent_run_status">;

const STATUSES = Constants.public.Enums.agent_run_status;
const FAILED: Status[] = ["error", "canceled"];
const FINISHED: Status[] = [...FAILED, "success"];

const listedRun = (status: Status, index: number) =>
  mapAgentRunRow(
    {
      branch_name: null,
      cost_provenance: "unavailable",
      created_at: `2026-07-18T12:00:${String(index).padStart(2, "0")}Z`,
      finished_at: null,
      id: `run-${index}`,
      input_tokens: null,
      last_activity_at: null,
      model_name: "gpt-5.5",
      model_provider: "codex",
      output_tokens: null,
      run_type: "code",
      sandbox_id: null,
      sandbox_provider: null,
      stage_id: "build",
      stage_name: "Build",
      stage_slug: "build",
      started_at: null,
      status,
      token_provenance: "unavailable",
      total_cost_usd: null,
      triggered_by_member_id: null,
      updated_at: "2026-07-18T12:00:00Z",
      usage_finalized_at: null,
    },
    new Map(),
    [],
  );

describe("normalizeWallieRuns", () => {
  // Fix: cfa1705e (#125)
  it("marks a run as retryable exactly when it failed or was canceled and no listed run is active", () => {
    // Every single status, then mixed histories: all finished, or with active work.
    const histories = fc.oneof(
      fc.constantFrom(...STATUSES).map((status) => [status]),
      fc.array(fc.constantFrom(...FINISHED), { maxLength: 8, minLength: 1 }),
      fc.array(fc.constantFrom(...STATUSES), { maxLength: 8 }),
    );
    fc.assert(
      fc.property(histories, (statuses) => {
        const idle = statuses.every((status) => FINISHED.includes(status));
        const retryable = normalizeWallieRuns(statuses.map(listedRun))
          .filter((run) => run.canRetry)
          .map((run) => run.id);
        const expected = statuses.flatMap((status, index) =>
          idle && FAILED.includes(status) ? [`run-${index}`] : [],
        );
        expect(retryable.sort()).toEqual(expected.sort());
      }),
    );
  });
});
