import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

import { readRetainedRunValidationEvidence } from "./read-run-evidence";

type Row = Record<string, unknown>;

const id = (digit: number) => `${digit}0000000-0000-4000-8000-000000000000`;
const commitSha = "a".repeat(40);
const treeSha = "b".repeat(40);
const sha256 = "c".repeat(64);
const at = "2026-12-01T00:00:00.000Z";
const checkpoint = {
  attempt_count: 1,
  job_id: id(4),
  output_sha: commitSha,
  repository_id: id(5),
  run_id: id(3),
  session_id: id(2),
  workspace_id: id(1),
};
const requiredKeys = ["tests", "browser:screenshot:page"];

/** A run whose required evidence takes every read: receipts, plan, reports, proofs and browser. */
const ROWS: Record<string, Row> = {
  session_browser_verification_assets: { id: id(6) },
  session_browser_verification_receipts: {
    records: [
      {
        browserSessionId: id(7),
        key: "page",
        kind: "screenshot",
        manifest: { assetId: id(6), contentType: "image/png", sha256, sizeBytes: 10 },
        path: "/",
        policy: "isolated-fixture-v1",
        status: "captured",
      },
    ],
  },
  session_validation_assets: { ...checkpoint, evidence_key: "tests/report", id: id(8) },
  session_validation_evidence: {
    ...checkpoint,
    assets: [],
    commit_sha: commitSha,
    created_at: at,
    records: [
      {
        command: "pnpm test",
        commitSha,
        completedAt: at,
        exitCode: 0,
        finalCommitSha: commitSha,
        finalTreeSha: treeSha,
        key: "tests",
        missingRequiredReports: [],
        provenance: "harness",
        reportKeys: [],
        startedAt: at,
        status: "passed",
        treeSha,
      },
    ],
    validation_tree_sha: treeSha,
  },
  session_validation_plans: {
    ...checkpoint,
    commit_sha: commitSha,
    plan: {
      browser: [
        {
          evidence: [{ kind: "screenshot", required: true }],
          excludedTestIds: [],
          interactions: [],
          key: "page",
          path: "/",
          regionTestId: "page",
          timeoutSeconds: 10,
        },
      ],
      commands: [
        {
          command: "pnpm test",
          key: "tests",
          reports: [{ key: "shot", kind: "screenshot", path: "shot.png", required: true }],
          timeoutSeconds: 60,
        },
      ],
      version: 2,
    },
    validation_tree_sha: treeSha,
  },
  session_visual_proof_assets: { ...checkpoint, evidence_key: "tests/shot", id: id(9) },
};

/** Reads the evidence through a real client; `answer` may replace the response for one table. */
async function read(answer: (table: string) => Response | undefined = () => undefined) {
  const tables: string[] = [];
  const admin = createClient<Database>("https://evidence.invalid", "fixture-key", {
    auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false },
    global: {
      fetch: async (input) => {
        const table = new URL(String(input)).pathname.split("/").at(-1) ?? "";
        tables.push(table);
        return answer(table) ?? Response.json(ROWS[table] ? [ROWS[table]] : []);
      },
    },
  });
  const evidence = await readRetainedRunValidationEvidence({ admin, checkpoint, requiredKeys });
  return { evidence, tables };
}

describe("readRetainedRunValidationEvidence", () => {
  // Fix: 41a704a8 (#1163)
  it("rejects when any of its six evidence tables cannot be read, and never reports the failed read as missing evidence", async () => {
    const { tables } = await read();
    expect([...tables].sort()).toEqual(Object.keys(ROWS).sort());

    const failure = fc.record({
      code: fc.constantFrom("57014", "42501", "PGRST301", "08006", "XX000"),
      message: fc.string(),
      status: fc.constantFrom(400, 401, 403, 404, 408, 429, 500),
    });
    await fc.assert(
      fc.asyncProperty(failure, async ({ code, message, status }) => {
        for (const failing of tables) {
          const failed = read((table) =>
            table === failing
              ? Response.json({ code, details: null, hint: null, message }, { status })
              : undefined,
          );
          await expect(failed, failing).rejects.toThrow("unavailable");
          // The same read without a row is an answer, not a failure.
          await expect(
            read((table) => (table === failing ? Response.json([]) : undefined)),
            failing,
          ).resolves.toBeDefined();
        }
      }),
      { numRuns: 25 },
    );
  });
});
