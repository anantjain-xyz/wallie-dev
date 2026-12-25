import { createHash } from "node:crypto";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { loadAttemptPredecessors } from "./stages";

type Admin = Parameters<typeof loadAttemptPredecessors>[0];
type Row = Record<string, unknown>;

const WORDS = ["plan", "build", "test", "ship", "design", "verify"];

/** What the database answers when the completed stages are named `slugs` now. */
function adminWith(slugs: string[], stages: Array<{ approved: boolean; versions: string[] }>) {
  const approvals = stages.map(({ approved, versions }, stage) => {
    const text = versions.at(-1)!;
    return {
      approval_receipt_id: approved ? `receipt-${stage}` : null,
      artifact_digest: approved ? createHash("sha256").update(text, "utf8").digest("hex") : null,
      artifact_id: approved ? `artifact-${stage}` : null,
      artifact_text: approved ? text : null,
      artifact_version: approved ? versions.length : null,
      current_stage_slug: slugs[stage],
      stage_id: `stage-${stage}`,
      stage_slug: WORDS[stage],
    };
  });
  const artifacts = stages.flatMap(({ versions }, stage) =>
    versions.map((artifact_json, index) => ({
      artifact_json,
      session_id: "session-1",
      stage_id: `stage-${stage}`,
      stage_slug: WORDS[stage],
      version: index + 1,
    })),
  );
  let found: Row[] = artifacts;
  const query = {
    eq(column: string, value: unknown) {
      found = found.filter((row) => row[column] === value);
      return query;
    },
    in(column: string, values: unknown[]) {
      found = found.filter((row) => values.includes(row[column]));
      return query;
    },
    select: () => query,
    then: <T>(resolve: (result: unknown) => T) =>
      Promise.resolve({ data: found, error: null }).then(resolve),
  };
  return {
    from: () => query,
    rpc: async () => ({ data: approvals, error: null }),
  } as unknown as Admin;
}

describe("loadAttemptPredecessors", () => {
  // Fix: 61a49908 (#544)
  it("gives the next prompt each earlier stage's own text under its current name after any renames and slug swaps", async () => {
    const stage = fc.record({
      // Stages completed before approval receipts existed have none.
      approved: fc.boolean(),
      versions: fc.array(fc.string(), { maxLength: 3, minLength: 1 }),
    });
    const renamed = fc.array(stage, { maxLength: 4, minLength: 1 }).chain((stages) =>
      fc.record({
        slugs: fc.shuffledSubarray(WORDS, {
          maxLength: stages.length,
          minLength: stages.length,
        }),
        stages: fc.constant(stages),
      }),
    );
    await fc.assert(
      fc.asyncProperty(renamed, async ({ slugs, stages }) => {
        const loaded = await loadAttemptPredecessors(adminWith(slugs, stages), "session-1");
        expect(loaded.promptArtifacts).toEqual(
          Object.fromEntries(stages.map(({ versions }, index) => [slugs[index], versions.at(-1)])),
        );
        expect(loaded.predecessors.map(({ stageId, stageSlug }) => [stageId, stageSlug])).toEqual(
          slugs.map((slug, index) => [`stage-${index}`, slug]),
        );
      }),
      { numRuns: 100 },
    );
  });
});
