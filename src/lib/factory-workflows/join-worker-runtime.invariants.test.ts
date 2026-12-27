import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

vi.mock("@/lib/pipeline/canonical-pr-publisher", () => ({ drainCanonicalPullRequests: vi.fn() }));

import { drainCanonicalPullRequests } from "@/lib/pipeline/canonical-pr-publisher";
import { syncJoinedCanonicalPullRequest } from "./join-worker-runtime";

const secret = "ghp_0123456789abcdefghijABCDEFGHIJ012345";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("canonical pull request sync after a workflow join", () => {
  // Fix: 2f9e0d55 (#1172)
  it("logs whatever the drain throws once, without its credentials, and never fails the join", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const withSecret = fc
      .string({ maxLength: 30 })
      .map((text) => `Drain failed. ${text} Authorization: Bearer ${secret}`);
    const thrown = fc.oneof(
      withSecret.map((message) => new Error(message)),
      withSecret.map((message) => new Error("Drain failed.", { cause: new Error(message) })),
      withSecret.map((message) => ({ message, code: "XX000" })),
      withSecret,
      fc.constant(undefined),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.option(
          thrown.map((error) => ({ error })),
          { nil: undefined },
        ),
        fc.boolean(),
        async (failure, aborted) => {
          warn.mockClear();
          vi.mocked(drainCanonicalPullRequests).mockImplementation(async () => {
            if (failure) throw failure.error;
            return { processed: 1, failed: 0 };
          });
          await expect(
            syncJoinedCanonicalPullRequest(
              {} as SupabaseClient<Database>,
              { parentSessionId: "session", runId: "run" },
              aborted ? AbortSignal.abort() : new AbortController().signal,
            ),
          ).resolves.toBeUndefined();
          expect(warn.mock.calls).toEqual(
            failure
              ? [
                  [
                    "[factory-workflow-join] canonical PR drain deferred",
                    {
                      sessionId: "session",
                      runId: "run",
                      error: expect.stringContaining(
                        failure.error ? "Drain failed." : "Non-error value",
                      ),
                    },
                  ],
                ]
              : [],
          );
          expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
        },
      ),
      { numRuns: 100 },
    );
  });
});
