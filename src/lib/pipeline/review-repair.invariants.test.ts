import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

vi.mock("@/lib/wallie/service", () => ({ resolveQueuedRunConfig: vi.fn() }));
vi.mock("@/lib/worker/wake", () => ({ wakeWorker: vi.fn() }));
vi.mock("@/features/github/pr-verification-auth", () => ({ mintPrVerificationToken: vi.fn() }));

import type { ObservedReviewThread } from "./automated-review";
import { createReviewRepairDriver, type ReviewRepairDecision } from "./review-repair";

const ids = {
  session: "00000000-0000-4000-8000-000000000001",
  observation: "00000000-0000-4000-8000-000000000002",
  epoch: "00000000-0000-4000-8000-000000000003",
  artifact: "00000000-0000-4000-8000-000000000006",
};
const contextReads = ["session_pr_epochs", "github_repositories", "github_installations"] as const;
type ContextRead = (typeof contextReads)[number];
type Reason = ReviewRepairDecision["reasons"][number];
type ReadError = { code?: string; message: string };

const thread = {
  id: "PRRT_1",
  isResolved: false,
  isOutdated: false,
  path: "src/a.ts",
  line: 4,
  root: {
    databaseId: 10,
    authorType: "Bot",
    authorLogin: "reviewbot",
    self: false,
    createdAt: "2026-12-08T00:00:00Z",
  },
  comments: [],
  commentCount: 1,
} as ObservedReviewThread;

/** Starts one repair whose read of `table` ends with `result`; returns the evidence error codes. */
async function evidenceErrors(input: {
  table: ContextRead;
  result: { data: null; error: ReadError | null };
  reasons: Reason[];
  headSha: string;
}): Promise<string[]> {
  const rows: Record<string, unknown> = {
    sessions: { id: ids.session, workspace_id: "ws", current_stage_id: "stage" },
    session_pr_verification_observations: {
      id: ids.observation,
      session_id: ids.session,
      head_sha: input.headSha,
      pr_epoch_id: ids.epoch,
      payload: { allChecks: { failed: [{ kind: "check_run", name: "lint" }] } },
    },
    session_pr_epochs: {
      session_id: ids.session,
      repository_id: "repository",
      github_repository_id: 42,
      repository_full_name: "acme/app",
    },
    github_repositories: { github_installation_id: "i", repo_id: 42, is_archived: false },
    github_installations: { installation_id: 7, suspended: false },
  };
  const started: Array<{ p_evidence: unknown }> = [];
  const admin = {
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () =>
          table === input.table ? input.result : { data: rows[table] ?? null, error: null },
      };
      return query;
    },
    rpc: async (_name: string, args: { p_evidence: unknown }) => {
      started.push(args);
      return { data: { outcome: "started" }, error: null };
    },
  } as unknown as SupabaseClient<Database>;
  const reached = async () => {
    throw new Error("GitHub must not be reached without its connection rows.");
  };
  await createReviewRepairDriver(admin, {
    mintToken: reached,
    resolveRunConfig: async () => ({
      modelProvider: "anthropic",
      modelName: "model",
      runType: "code",
    }),
    wake: async () => undefined,
  }).start({
    sessionId: ids.session,
    artifactId: ids.artifact,
    observationId: ids.observation,
    decision: {
      decision: "repair",
      reason: input.reasons[0],
      reasons: input.reasons,
      blockers: [],
      repairBlockers: [],
    },
    reviewThreads: [thread],
  });
  expect(started).toHaveLength(1);
  const evidence = started[0]!.p_evidence as {
    errors?: string[];
    reviewComments?: { errors: string[] };
  };
  return [...(evidence.errors ?? []), ...(evidence.reviewComments?.errors ?? [])];
}

const readError: fc.Arbitrary<ReadError> = fc.record(
  {
    code: fc.oneof(fc.constantFrom("57014", "42501", "PGRST301", ""), fc.string({ maxLength: 8 })),
    message: fc.string({ maxLength: 40 }),
  },
  { requiredKeys: ["message"] },
);

describe("review repair evidence", () => {
  // Fix: 75c66ee7 (#1156)
  it("a CI repair never reports a failed epoch, repository or installation read as the row being absent", async () => {
    await fc.assert(
      fc.asyncProperty(
        readError,
        fc.constantFrom<Reason[]>(["ci_failure"], ["ci_failure", "review_comments"]),
        fc.stringMatching(/^[a-f0-9]{40}$/),
        async (error, reasons, headSha) => {
          for (const table of contextReads) {
            const read = { table, reasons, headSha };
            const failed = await evidenceErrors({ ...read, result: { data: null, error } });
            const absent = await evidenceErrors({ ...read, result: { data: null, error: null } });
            expect(failed, `${table} read failed`).toHaveLength(reasons.length);
            expect(new Set(failed)).toEqual(new Set(["github_evidence_unavailable"]));
            expect(absent, `${table} row absent`).toHaveLength(reasons.length);
            for (const code of failed) expect(absent).not.toContain(code);
          }
        },
      ),
      { numRuns: 40 },
    );
  });
});
