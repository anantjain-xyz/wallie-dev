import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

const mocked = vi.hoisted(() => ({ repository: vi.fn(), sandbox: vi.fn() }));
vi.mock("./source-delivery", () => ({ resolveSourceDeliveryRepository: mocked.repository }));
vi.mock("./source-delivery-sandbox", () => ({ withSourceGitSandbox: mocked.sandbox }));

import { drainCanonicalPullRequests } from "./canonical-pr-publisher";

/** Every place that can stop a stage's commits from reaching a pull request, in order. */
const STEPS = [
  "claim_session_pr_sync",
  "session_pr_operations",
  "session_pr_epochs",
  "assert_session_pr_sync_claim",
  "repository",
  "GitHub",
  "git",
] as const;
type Step = (typeof STEPS)[number];

const repository = {
  delivery: { repository_full_name: "acme/app" },
  repositoryNumericId: 777,
  token: "token",
};
const operation = {
  id: "operation-1",
  workspace_id: "workspace-1",
  session_id: "session-1",
  epoch_id: "epoch-1",
  checkpoint_run_id: "run-1",
  claim_id: "claim-1",
};
const epoch = {
  id: "epoch-1",
  session_id: operation.session_id,
  workspace_id: operation.workspace_id,
  repository_full_name: repository.delivery.repository_full_name,
  github_repository_id: repository.repositoryNumericId,
  branch_name: "wallie/session-1",
  base_branch: "main",
  fence_branch: "refs/wallie/fences/epoch-1",
  pr_number: null,
};
const rows: Record<string, unknown> = {
  session_pr_operations: operation,
  session_pr_epochs: epoch,
};

/** The publisher's collaborators, working until the failing step. */
function install(failing: Step, how: "rejects" | "error result", error: Error) {
  const recorded: Record<string, unknown>[] = [];
  let reached = false;
  const answer = (step: string, data: unknown) => {
    if (step !== failing) return Promise.resolve({ data, error: null });
    reached = true;
    return how === "rejects" ? Promise.reject(error) : Promise.resolve({ data: null, error });
  };
  const admin = {
    rpc: (name: string, args: Record<string, unknown>) => ({
      abortSignal: () => {
        if (name === "fail_session_pr_sync") recorded.push(args);
        return answer(name, name === "claim_session_pr_sync" ? operation.claim_id : true);
      },
    }),
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        abortSignal: () => query,
        single: () => answer(table, rows[table]),
      };
      return query;
    },
  } as unknown as SupabaseClient<Database>;
  mocked.repository.mockImplementation(async () => {
    if (failing !== "repository") return repository;
    reached = true;
    throw error;
  });
  mocked.sandbox.mockImplementation(async () => {
    reached = true;
    throw error;
  });
  vi.stubGlobal("fetch", async () => {
    if (failing !== "GitHub") return Response.json([]);
    reached = true;
    if (how === "rejects") throw error;
    return Response.json({ message: error.message }, { status: 502 });
  });
  return { admin, recorded, reached: () => reached };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("pull request synchronization that opened nothing", () => {
  // Fix: e9e5312d (#182)
  it("is counted and logged once with its operation, and never with the error's credentials, wherever it stopped", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("rejects" as const, "error result" as const),
        fc.stringMatching(/^ghp_[A-Za-z0-9]{36}$/),
        async (how, secret) => {
          for (const step of STEPS) {
            warn.mockClear();
            const { admin, recorded, reached } = install(
              step,
              how,
              new Error(`Bearer ${secret} failed`),
            );
            const result = await drainCanonicalPullRequests(admin, {
              limit: 1,
              sessionId: operation.session_id,
            });
            expect(reached(), step).toBe(true);
            expect(result, step).toEqual({ processed: 0, failed: 1 });
            // Before the operation is read there is no identity to log or to record against.
            const known = STEPS.indexOf(step) > STEPS.indexOf("session_pr_operations");
            expect(warn.mock.calls, step).toEqual([
              [
                "[canonical-pr] synchronization deferred",
                { operationId: known ? operation.id : undefined },
              ],
            ]);
            expect(recorded, step).toEqual(
              known
                ? [
                    expect.objectContaining({
                      p_operation_id: operation.id,
                      p_error_code: expect.stringMatching(/^[a-z_]+$/),
                    }),
                  ]
                : [],
            );
            expect(JSON.stringify([warn.mock.calls, recorded])).not.toContain(secret);
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  it("reports a failed sweep or failure record by its RPC, reason and operation, without credentials, and still finishes the batch", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("release_expired_pending_pr_reviews", "fail_session_pr_sync"),
        fc.constantFrom("rejects" as const, "error result" as const),
        fc.stringMatching(/^[a-z]{4,10} [a-z]{4,10}$/),
        fc.stringMatching(/^ghp_[A-Za-z0-9]{36}$/),
        async (failing, how, words, secret) => {
          warn.mockClear();
          const { admin } = install("repository", "rejects", new Error("Repository gone."));
          const database = admin as unknown as { rpc(name: string, args: object): unknown };
          const rpc = database.rpc.bind(database);
          const error = { code: "42501", message: `${words}; Authorization: Bearer ${secret}` };
          vi.spyOn(database, "rpc").mockImplementation((name, args) =>
            name === failing
              ? {
                  abortSignal: () =>
                    how === "rejects"
                      ? Promise.reject(error)
                      : Promise.resolve({ data: null, error }),
                }
              : rpc(name, args),
          );
          expect(await drainCanonicalPullRequests(admin, { limit: 1 })).toEqual({
            processed: 0,
            failed: 1,
          });
          const lines = warn.mock.calls.map((line) => JSON.stringify(line));
          const reports = lines.filter((line) => line.includes(failing));
          expect(reports).toEqual([expect.stringContaining(words)]);
          if (failing === "fail_session_pr_sync") expect(reports[0]).toContain(operation.id);
          expect(lines.join()).not.toContain(secret);
        },
      ),
      { numRuns: 40 },
    );
  });
});
