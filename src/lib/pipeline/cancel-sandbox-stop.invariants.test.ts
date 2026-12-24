import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeSandbox, listRunningFakeSandboxes } from "@/lib/sandbox/fake";
import type { SandboxConnection, SandboxProvider } from "@/lib/sandbox/types";
import type { Database } from "@/lib/supabase/database.types";

import { stopRunSandbox } from "./cancel";

const mocked = vi.hoisted(() => ({
  connections: new Map<string, unknown>(),
  stopById: (() => Promise.resolve()) as () => Promise<void>,
}));

vi.mock("@/lib/sandbox/provider-contract", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sandbox/provider-contract")>()),
  loadSandboxProviderDriver: async () => ({ stopById: () => mocked.stopById() }),
}));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadWorkspaceSandboxConnection: async (_admin: unknown, _workspace: string, provider: string) =>
    mocked.connections.has(provider) ? { connection: mocked.connections.get(provider) } : null,
}));
vi.mock("@/lib/sandbox-connections/cleanup-receipts", () => ({
  hasSandboxCleanupReceipt: async () => false,
}));

const connection = (provider: SandboxProvider) =>
  ({
    credentials: { apiKey: "key", projectId: "project", teamId: "team", token: "token" },
    provider,
    revision: "revision",
  }) as SandboxConnection;

const run = (provider: string, sandboxId: string) => ({
  id: "run",
  sandbox_connection_revision: "revision",
  sandbox_id: sandboxId,
  sandbox_provider: provider,
  sandbox_vercel_project_id: null,
  sandbox_vercel_team_id: null,
  workspace_id: "workspace",
});
const admin = {} as SupabaseClient<Database>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("stopping a run's sandbox", () => {
  // Fix: 8a85bec3 (#1162)
  it("reports the sandbox stopped only when the provider confirmed the stop in time", async () => {
    // Every provider allows itself at most 65 seconds to answer a stop.
    const patienceMs = 65_000;
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("vercel", "e2b", "daytona"),
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom("confirms", "refuses", "never answers"),
        fc.integer({ min: 0, max: 29_999 }),
        fc.string(),
        async (provider, connected, strict, answer, delayMs, reason) => {
          mocked.connections = new Map(connected ? [[provider, connection(provider)]] : []);
          let confirmed = false;
          mocked.stopById = async () => {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
            if (answer === "refuses") throw new Error(reason);
            if (answer === "never answers") await new Promise(() => undefined);
            confirmed = true;
          };
          let stopped: boolean | "failed" | undefined;
          void stopRunSandbox(admin, run(provider, "sandbox"), new Map(), {
            ...(strict ? { throwOnError: true } : {}),
          }).then(
            (value) => (stopped = value),
            () => (stopped = "failed"),
          );
          await vi.advanceTimersByTimeAsync(patienceMs);
          expect(stopped).toBe(confirmed ? true : strict ? "failed" : false);
          expect(confirmed).toBe(connected && answer === "confirms");
        },
      ),
      { numRuns: 150 },
    );
  });

  // Fix: 8a85bec3 (#1162)
  it.each([undefined, "fake", "vercel", "e2b", "daytona"])(
    "reports a local sandbox stopped only when it is (WALLIE_SANDBOX_IMPL %s)",
    async (implementation) => {
      vi.stubEnv("WALLIE_SANDBOX_IMPL", implementation);
      const sandbox = new FakeSandbox();
      const stopped = await stopRunSandbox(admin, run("fake", sandbox.id));
      const running = (await listRunningFakeSandboxes()).some(({ id }) => id === sandbox.id);
      expect(stopped).toBe(!running);
      await sandbox.stop();
    },
  );
});
