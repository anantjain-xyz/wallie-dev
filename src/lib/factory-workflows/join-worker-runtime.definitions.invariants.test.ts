import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

const claimed = vi.hoisted(() => ({ failure: undefined as unknown }));
vi.mock("./join-worker-claim", () => ({
  startFactoryWorkflowJoinClaim: async () => {
    throw claimed.failure;
  },
}));

import { processFactoryWorkflowJoinJob } from "./join-worker-runtime";

type Input = Parameters<typeof processFactoryWorkflowJoinJob>[0];

/** The code the database raises when it pauses a claim for a Git continuity release. */
const pauseCode = "P499P";
const thrown = fc.oneof(
  fc.string().map((message) => new Error(message)),
  fc.string().map((message) => new TypeError(message, { cause: "earlier" })),
  fc.record({
    code: fc.constantFrom(pauseCode, "PT409", "57014", "P0001"),
    message: fc.string(),
  }),
  fc.string().map((message) => Object.assign(new Error(message), { code: pauseCode })),
  fc.string(),
);

describe("workflow join worker invariants", () => {
  // Fix: 41a704a8 (#1163)
  it("keeps whatever the claim threw as the cause of every generic join error", async () => {
    await fc.assert(
      fc.asyncProperty(thrown, fc.boolean(), async (failure, deferred) => {
        claimed.failure = failure;
        // The deferral is one RPC that answers whether the paused claim was returned to the queue.
        const answer = Promise.resolve({ data: deferred, error: null });
        const admin = {
          rpc: () => Object.assign(answer, { abortSignal: () => answer }),
        } as unknown as Input["admin"];
        const paused =
          typeof failure === "object" && "code" in failure && failure.code === pauseCode;

        const outcome = await processFactoryWorkflowJoinJob({
          admin,
          job: { id: "job", workspace_id: "workspace", session_id: "session", attempt_count: 1 },
          signal: new AbortController().signal,
          deadlineAt: "2099-01-01T00:00:00.000Z",
          resources: {} as Input["resources"],
        }).catch((error: unknown) => error);

        if (paused && deferred) {
          expect(outcome).toBe("handled");
          return;
        }
        if (!(outcome instanceof Error)) throw new Error("The join claim failure was swallowed.");
        expect(outcome.message).toBe(
          paused
            ? "Workflow join release deferral could not be verified."
            : "Workflow join dispatch failed.",
        );
        expect(outcome.cause).toBe(failure);
      }),
      { numRuns: 200 },
    );
  });
});
