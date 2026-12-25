import fc from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { processPipelineJob } from "./processor";
import { PipelineWorld } from "./processor-world.fixtures";

const current = vi.hoisted(() => ({ lifetimes: [] as unknown[] }));

vi.mock("@/lib/sandbox", () => ({
  createSessionSandbox: async ({ timeoutMs }: { timeoutMs?: number }) => {
    current.lifetimes.push(timeoutMs);
    throw new Error("No capacity");
  },
  resolveSandboxImplementation: () => "vercel",
  stopSandboxById: async () => false,
}));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadRequiredWorkspaceSandboxConnection: async () => ({
    connection: { credentials: {}, provider: "vercel", revision: "revision-1" },
    provider: "vercel",
  }),
}));
vi.mock("@/lib/sandbox-capabilities/readiness", () => ({
  assertCurrentSandboxCapabilityCheck: async () => undefined,
}));
vi.mock("@/features/github/sandbox-token", () => ({
  mintSandboxRepositoryToken: async () => "synthetic-token",
}));

beforeEach(() => {
  // The clock stands still, so all of the attempt is left when the sandbox is requested.
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 14), toFake: ["Date"] });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

// Fix: cc80dc46 (#1034)
it("asks for a sandbox that lives as long as the attempt may still run, for every attempt of 1 minute to 24 hours", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(
        fc.integer({ max: DAY, min: MINUTE }),
        fc.constantFrom(MINUTE, 30 * MINUTE, 30 * MINUTE + 1, DAY),
      ),
      async (left) => {
        const world = new PipelineWorld();
        current.lifetimes.length = 0;
        await processPipelineJob({
          admin: world.database.client,
          deadlineAt: new Date(Date.now() + left).toISOString(),
          job: world.job,
        });
        expect(current.lifetimes).toEqual([left]);
      },
    ),
    { numRuns: 40 },
  );
});
