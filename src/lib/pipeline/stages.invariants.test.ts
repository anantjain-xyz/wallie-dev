import { createHash } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

import { loadAttemptPredecessors } from "./stages";

const digest = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

// One completed stage: the retained text of every version (version 1 first) and the version a
// reviewer approved, or null for a completion from before approvals were recorded.
const stageHistory = fc
  .record({
    versions: fc.array(fc.string({ unit: "binary", maxLength: 12 }), {
      minLength: 1,
      maxLength: 5,
    }),
    approved: fc.option(fc.nat(), { nil: null, freq: 4 }),
    renamed: fc.boolean(),
  })
  .map(({ versions, approved, renamed }) => ({
    texts: versions.map((text, index) => `v${index + 1} ${text}`),
    approvedVersion: approved === null ? null : 1 + (approved % versions.length),
    renamed,
  }));
type StageHistory = typeof stageHistory extends fc.Arbitrary<infer T> ? T : never;

function approvalRow(stage: StageHistory, index: number) {
  const version = stage.approvedVersion;
  const text = version === null ? null : stage.texts[version - 1]!;
  return {
    completion_id: `completion-${index}`,
    stage_id: `stage-${index}`,
    stage_slug: stage.renamed ? `old-${index}` : `slug-${index}`,
    current_stage_slug: `slug-${index}`,
    approval_receipt_id: version === null ? null : `receipt-${index}`,
    artifact_id: version === null ? null : `artifact-${index}-${version}`,
    artifact_version: version,
    artifact_digest: text === null ? null : digest(text),
    artifact_text: text,
  };
}

/** A database holding every retained version; `rows` is what the approval receipts say. */
function database(stages: StageHistory[], rows: ReturnType<typeof approvalRow>[]) {
  const artifacts = stages.flatMap((stage, index) =>
    stage.texts.map((text, version) => ({
      stage_id: `stage-${index}`,
      version: version + 1,
      artifact_json: text,
    })),
  );
  return createClient<Database>("http://localhost:9999", "test-service-role", {
    global: {
      fetch: async (request: string | URL | Request) => {
        const url = new URL(request instanceof Request ? request.url : request);
        if (url.pathname.endsWith("/load_attempt_predecessor_approvals")) {
          return Response.json(rows);
        }
        expect(url.pathname).toBe("/rest/v1/session_artifacts");
        const wanted = new Set(url.searchParams.get("stage_id")?.slice(4, -1).split(","));
        return Response.json(artifacts.filter((row) => wanted.has(row.stage_id)));
      },
    },
  });
}

describe("predecessor artifacts of an attempt", () => {
  // Fix: acba336b (#651)
  it("gives every approved stage's prompt text and identity from the approved version, whatever newer versions were retained", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(stageHistory, { minLength: 1, maxLength: 4 }), async (stages) => {
        const { promptArtifacts, predecessors } = await loadAttemptPredecessors(
          database(stages, stages.map(approvalRow)),
          "session",
        );
        stages.forEach((stage, index) => {
          if (stage.approvedVersion === null) {
            expect(predecessors[index]).toMatchObject({ status: "legacy_unverified" });
            return;
          }
          const text = stage.texts[stage.approvedVersion - 1]!;
          expect(promptArtifacts[`slug-${index}`]).toBe(text);
          expect(predecessors[index]).toMatchObject({
            status: "approved",
            artifactVersion: stage.approvedVersion,
            artifactDigest: digest(text),
          });
        });
      }),
    );
  });

  // Fix: acba336b (#651)
  it("refuses every artifact text that differs from the text the approval receipt recorded", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(stageHistory, { minLength: 1, maxLength: 4 }),
        fc.nat(),
        fc.constantFrom<(text: string) => string | null>(
          (text) => `${text} `,
          (text) => text.slice(1),
          (text) => text.toUpperCase(),
          () => "",
          () => null,
        ),
        async (stages, pick, alter) => {
          const rows = stages.map(approvalRow);
          const row = rows[pick % rows.length]!;
          fc.pre(row.artifact_text !== null);
          row.artifact_text = alter(row.artifact_text!);
          await expect(loadAttemptPredecessors(database(stages, rows), "session")).rejects.toThrow(
            "does not match its approval receipt",
          );
        },
      ),
    );
  });
});
