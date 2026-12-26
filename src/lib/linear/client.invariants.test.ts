import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fetchLinearStateObservations } from "@/lib/linear-routing/observations";

import { fetchLinearIssue, verifyLinearApiKey } from "./client";

const STAMP = "2026-10-02T00:00:00Z";
const issue = (cursor: number, pages: number) => ({
  id: "66310000-0000-4000-8000-000000000001",
  identifier: "ENG-1",
  title: "Fix it",
  description: null,
  url: "https://linear.app/acme/issue/ENG-1",
  updatedAt: STAMP,
  state: { id: "state-1", name: "Todo" },
  team: null,
  project: null,
  stateHistory: {
    nodes: [
      {
        id: `span-${cursor}`,
        stateId: "state-1",
        startedAt: STAMP,
        endedAt: cursor === pages ? null : STAMP,
      },
    ],
    pageInfo: { hasNextPage: cursor < pages, endCursor: String(cursor + 1) },
  },
});

/** The deadlines handed out, each to be ended by the test instead of by the clock. */
let deadlines: { ms: number; pass: () => void }[];
beforeEach(() => {
  deadlines = [];
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    deadlines.push({
      ms,
      pass: () => controller.abort(new DOMException("The operation timed out.", "TimeoutError")),
    });
    return controller.signal;
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Linear answers every request but the `stalled`th, whose headers or body never arrive. */
function linear(pages: number, stalled: number, part: "headers" | "body") {
  let requests = 0;
  const reached = Promise.withResolvers<void>();
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const index = requests++;
    const { variables } = JSON.parse(String(init.body)) as { variables?: Record<string, string> };
    if (index === stalled) {
      const never = new Promise<never>((_, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      });
      reached.resolve();
      return part === "headers" ? never : Object.assign(new Response(""), { json: () => never });
    }
    const page = issue(Number(variables?.after ?? 0), pages);
    return Response.json({ data: { issue0: page, issue: page, viewer: { id: "viewer" } } });
  });
  return reached.promise;
}

describe("a request to Linear that stalls", () => {
  it("ends its caller within ten seconds, whichever request of whichever caller it is", async () => {
    const callers = {
      "observe states": (key: string) => fetchLinearStateObservations(key, ["ENG-1"]),
      "link an issue": (key: string) => fetchLinearIssue(key, "ENG-1"),
      "test the key": (key: string) => verifyLinearApiKey(key),
    };
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...(Object.keys(callers) as (keyof typeof callers)[])),
        fc.integer({ min: 0, max: 3 }),
        fc.constantFrom("headers" as const, "body" as const),
        async (caller, page, part) => {
          deadlines = [];
          const stalled = caller === "observe states" ? page : 0;
          const reached = linear(3, stalled, part);
          const outcome = callers[caller]("key").then(
            (value) => value,
            (error: unknown) => error,
          );
          await reached;
          // One deadline for each request, so an earlier page cannot use up a later one's time.
          expect(deadlines.map(({ ms }) => ms)).toEqual(Array(stalled + 1).fill(10_000));
          deadlines.at(-1)!.pass();
          const ended = await outcome;
          if (caller === "observe states") expect(ended).toMatchObject({ name: "TimeoutError" });
          else if (caller === "link an issue")
            expect(ended).toEqual(new Error("Linear did not respond in time. Try again."));
          else
            expect(ended).toEqual({
              error: "Linear did not respond in time. Try again.",
              ok: false,
            });
        },
      ),
      {
        numRuns: 60,
        examples: [
          ["observe states", 0, "headers"],
          ["link an issue", 0, "body"],
          ["test the key", 0, "headers"],
        ],
      },
    );
  });
});
