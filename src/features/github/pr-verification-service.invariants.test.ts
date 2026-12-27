import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

const mocks = vi.hoisted(() => ({ collect: vi.fn(), mint: vi.fn() }));
vi.mock("./pr-verification-auth", () => ({
  mintPrVerificationToken: mocks.mint,
  PrVerificationAuthError: class extends Error {},
}));
vi.mock("./pr-verification-api", () => ({
  collectPrVerification: mocks.collect,
  PrVerificationApiError: class extends Error {},
}));

import { claim as baseClaim, workspaceId } from "./pr-verification-claim.fixtures";
import { reconcileGitHubPrVerification } from "./pr-verification-service";

const claim = {
  ...baseClaim,
  repository_full_name: "acme/app",
  github_repository_id: 777,
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

type Step = {
  claim: "claimed" | "claim fails" | "malformed" | "none";
  collected: boolean;
  finish: "accepted" | "rejected" | "finish fails";
};
const step = fc.record<Step>({
  claim: fc.oneof(
    { weight: 6, arbitrary: fc.constant("claimed" as const) },
    { weight: 3, arbitrary: fc.constantFrom("claim fails" as const, "malformed" as const) },
    { weight: 1, arbitrary: fc.constant("none" as const) },
  ),
  collected: fc.boolean(),
  finish: fc.oneof(
    { weight: 4, arbitrary: fc.constant("accepted" as const) },
    { weight: 1, arbitrary: fc.constantFrom("rejected" as const, "finish fails" as const) },
  ),
});

// Fix: 68c67523 (#814)
it("returns the counts already saved, marked incomplete, wherever a workspace batch fails after its first claim", async () => {
  await fc.assert(
    fc.asyncProperty(fc.tuple(step, step, step), async (steps) => {
      const remaining = [...steps];
      let current: Step | undefined;
      let claimed = 0;
      let failed = false;
      const saved = { failed: 0, refreshed: 0 };
      const answer = (name: string, args: Record<string, unknown>) => {
        if (name === "enqueue_due_github_pr_refreshes") return { data: 1, error: null };
        if (name === "claim_github_pr_refresh") {
          current = remaining.shift();
          if (current?.claim === "claim fails") {
            failed = true;
            return { data: null, error: { message: "unavailable" } };
          }
          if (current?.claim === "malformed") {
            failed = true;
            return { data: { ...claim, pr_number: "592" }, error: null };
          }
          if (current?.claim !== "claimed") return { data: null, error: null };
          claimed += 1;
          return { data: claim, error: null };
        }
        if (current?.finish === "finish fails") {
          failed = true;
          return { data: null, error: { message: "unavailable" } };
        }
        if (current?.finish === "accepted") saved[args.p_error_code ? "failed" : "refreshed"] += 1;
        return { data: current?.finish === "accepted", error: null };
      };
      const admin = {
        rpc: (name: string, args: Record<string, unknown>) => ({
          abortSignal: async () => answer(name, args),
        }),
      } as unknown as SupabaseClient<Database>;
      mocks.mint.mockResolvedValue({ token: "token", installationPermissions: {} });
      mocks.collect.mockImplementation(async () => {
        if (!current?.collected) throw new Error("GitHub is unavailable.");
        return { headSha: "a".repeat(40), baseSha: "b".repeat(40), payload: { version: 1 } };
      });

      const outcome = await reconcileGitHubPrVerification(admin, { workspaceId }).catch(
        (error: Error) => `threw: ${error.message}`,
      );

      if (claimed === 0 && failed) {
        // Nothing was checked, so there is no progress to report.
        expect(outcome).toMatch(/^threw: /);
      } else {
        expect(outcome).toMatchObject({ checked: claimed, ...saved });
        expect(typeof outcome === "object" && Boolean(outcome.incomplete)).toBe(failed);
      }
    }),
    { numRuns: 200 },
  );
});
