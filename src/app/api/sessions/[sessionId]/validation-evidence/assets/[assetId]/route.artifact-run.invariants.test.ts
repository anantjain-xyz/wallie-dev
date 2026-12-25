import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { loadArtifactEvidenceLinks } from "@/lib/validation-evidence/artifact-links";
import type { Database } from "@/lib/supabase/database.types";

const mocked = vi.hoisted(() => ({ createSupabaseServerClient: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: async () => ({ id: userId }) }));

import { GET } from "./route";

const id = (kind: number, index = 0) =>
  `${`${kind}`.repeat(8)}-0000-4000-8000-${`${index}`.padStart(12, "0")}`;
const userId = id(1);
const workspaceId = id(2);
const sessionId = id(3);
const contents = Buffer.from("redacted command output\n");

type Row = Record<string, unknown>;

/** Tables that answer `eq` filters, as the database would. */
function database(tables: Record<string, Row[]>) {
  return {
    from(table: string) {
      let rows = tables[table] ?? [];
      const query = {
        abortSignal: () => query,
        eq(column: string, value: unknown) {
          rows = rows.filter((row) => row[column] === value);
          return query;
        },
        limit: async (count: number) => ({ data: rows.slice(0, count), error: null }),
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null, status: 200 }),
        select: () => query,
      };
      return query;
    },
    storage: {
      from: () => ({
        download: () => ({
          asStream: async () => ({ data: new Blob([contents]).stream(), error: null }),
        }),
      }),
    },
  };
}

/** Runs of one session. Each may have an artifact, and evidence for the artifact's commit or another. */
const runs = fc.array(
  fc.record({
    artifact: fc.boolean(),
    assets: fc.integer({ max: 2, min: 1 }),
    receipt: fc.constantFrom("same commit", "same commit", "same commit", "other commit", "none"),
  }),
  { maxLength: 4, minLength: 2 },
);

describe("evidence of an artifact", () => {
  // Fix: a340c739 (#611)
  it("is served and linked for an artifact exactly when it belongs to the run and commit that produced that artifact", async () => {
    await fc.assert(
      fc.asyncProperty(runs, async (history) => {
        const checkpointed = [{ ...history[0]!, artifact: true }, ...history.slice(1)];
        const scope = { session_id: sessionId, workspace_id: workspaceId };
        const assets = checkpointed.flatMap(({ assets: count }, run) =>
          Array.from({ length: count }, (_, index) => ({
            ...scope,
            content_type: "text/plain",
            // Every run names its reports alike, so a key alone does not tell runs apart.
            evidence_key: `check/report-${index}`,
            id: id(5, run * 10 + index),
            run_id: id(4, run),
            sha256: createHash("sha256").update(contents).digest("hex"),
            size_bytes: contents.length,
            storage_path: `${workspaceId}/${id(4, run)}/${id(5, run * 10 + index)}`,
          })),
        );
        const client = database({
          session_git_checkpoints: checkpointed.flatMap(({ artifact }, run) =>
            artifact
              ? [
                  {
                    ...scope,
                    artifact_id: id(6, run),
                    output_sha: `sha-${run}`,
                    run_id: id(4, run),
                  },
                ]
              : [],
          ),
          session_validation_assets: assets,
          session_validation_evidence: checkpointed.flatMap(({ receipt }, run) =>
            receipt === "none"
              ? []
              : [
                  {
                    ...scope,
                    commit_sha: receipt === "same commit" ? `sha-${run}` : "sha-other",
                    run_id: id(4, run),
                  },
                ],
          ),
          sessions: [{ archived_at: null, id: sessionId, workspace_id: workspaceId }],
          workspace_members: [
            {
              id: id(7),
              is_active: true,
              kind: "human",
              role: "member",
              user_id: userId,
              ...scope,
            },
          ],
        });
        mocked.createSupabaseServerClient.mockResolvedValue(client);

        for (const [run, { receipt }] of checkpointed.entries()) {
          const artifactId = id(6, run);
          const own = assets
            .filter((asset) => asset.run_id === id(4, run))
            .filter(() => checkpointed[run]!.artifact && receipt === "same commit")
            .map((asset) => asset.id);
          for (const asset of assets) {
            const response = await GET(
              new Request(`https://wallie.test/evidence?artifactId=${artifactId}`),
              { params: Promise.resolve({ assetId: asset.id, sessionId }) },
            );
            expect(response.status, `artifact of run ${run}, asset ${asset.id}`).toBe(
              own.includes(asset.id) ? 200 : 409,
            );
          }
          const links = await loadArtifactEvidenceLinks({
            artifactId,
            sessionId,
            supabase: client as unknown as SupabaseClient<Database>,
            workspaceId,
          });
          expect([...links.values()]).toEqual(
            own.map(
              (asset) =>
                `/api/sessions/${sessionId}/validation-evidence/assets/${asset}?artifactId=${artifactId}`,
            ),
          );
        }
      }),
      { numRuns: 40 },
    );
  });
});
