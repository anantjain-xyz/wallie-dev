import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createUtilitySandbox, stopSandboxById } from "@/lib/sandbox";
import { SANDBOX_PROVIDER_IDS, type SandboxHandle } from "@/lib/sandbox/types";
import { loadRequiredWorkspaceSandboxConnection } from "@/lib/sandbox-connections/server";
import type { Database } from "@/lib/supabase/database.types";
import {
  recordWorkspaceSandbox,
  reserveWorkspaceSandbox,
  settleWorkspaceResource,
} from "@/lib/workspaces/resource-operations";

import { SOURCE_CHECKPOINT_REF } from "./source-checkpoint";
import {
  readRetainedSourceRefInSandbox,
  restoreAndPushSourceInSandbox,
} from "./source-delivery-sandbox";

vi.mock("@/lib/sandbox", () => ({ createUtilitySandbox: vi.fn(), stopSandboxById: vi.fn() }));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadRequiredWorkspaceSandboxConnection: vi.fn(),
}));
vi.mock("@/lib/workspaces/resource-operations", async (original) => ({
  ...(await original<typeof import("@/lib/workspaces/resource-operations")>()),
  reserveWorkspaceSandbox: vi.fn(),
  recordWorkspaceSandbox: vi.fn(),
  settleWorkspaceResource: vi.fn(),
}));

beforeEach(() => vi.resetAllMocks());

const headSha = "b".repeat(40);
const bytes = Buffer.from(`# v2 git bundle\n${headSha} ${SOURCE_CHECKPOINT_REF}\n\nsynthetic-pack`);
const runId = "00000000-0000-4000-8000-000000000001";
const remote = { remoteUrl: "https://github.com/example/repo.git", token: "synthetic-token" };

describe("the sandbox a source delivery uses", () => {
  // Fix: d49fbc2e (#780)
  it("is disposed exactly once by the time delivery settles, whichever command, upload, stop, settlement or disposal fails", async () => {
    const failure = fc.record({
      provider: fc.constantFrom(...SANDBOX_PROVIDER_IDS),
      operation: fc.constantFrom("push", "read"),
      // Command 0 is mkdir; git commands and the bundle upload follow. 99 never fails.
      failingCall: fc.oneof(fc.constant(99), fc.nat({ max: 9 })),
      failsBy: fc.constantFrom("exit", "throw"),
      stopFails: fc.boolean(),
      settleFails: fc.boolean(),
      disposeFails: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(failure, async (plan) => {
        let calls = 0;
        const disposals: string[] = [];
        const step = () => {
          const fails = calls++ === plan.failingCall;
          if (fails && plan.failsBy === "throw") throw new Error("Provider call failed");
          return fails ? 128 : 0;
        };
        const handle: SandboxHandle = {
          id: "helper",
          repoPath: "/unused",
          readFile: async () => null,
          stop: async () => undefined,
          writeFile: async () => {
            if (step()) throw new Error("Upload failed");
          },
          [Symbol.asyncDispose]: async () => {
            disposals.push("helper");
            if (plan.disposeFails) throw new Error("Client did not close");
          },
          exec: async (_command, args) => {
            const code = step();
            return {
              output: async () => ({
                stdout: args.includes("unbundle") ? `${headSha} ${SOURCE_CHECKPOINT_REF}\n` : "",
                stderr: "",
              }),
              exitCode: Promise.resolve(code),
              logs: async function* () {},
              kill: async () => undefined,
            };
          },
        };
        vi.mocked(loadRequiredWorkspaceSandboxConnection).mockResolvedValue({
          connection: { provider: plan.provider, revision: "revision", credentials: {} },
        } as never);
        vi.mocked(reserveWorkspaceSandbox).mockResolvedValue("operation");
        vi.mocked(recordWorkspaceSandbox).mockResolvedValue(true);
        vi.mocked(settleWorkspaceResource).mockImplementation(async () => {
          if (plan.settleFails) throw new Error("Database unavailable");
        });
        vi.mocked(stopSandboxById).mockImplementation(async () => {
          if (plan.stopFails) throw new Error("Provider refused the stop");
          return true;
        });
        vi.mocked(createUtilitySandbox).mockImplementation(async (request) => {
          await request.onSandboxCreated({ provider: plan.provider, sandboxId: handle.id });
          return handle;
        });
        const admin = {
          from: () => ({ update: () => ({ eq: async () => ({ error: null }) }) }),
        } as unknown as SupabaseClient<Database>;
        const context = { admin, workspaceId: "workspace", runId: "run" };
        const delivery: Promise<unknown> =
          plan.operation === "push"
            ? restoreAndPushSourceInSandbox(
                {
                  ...remote,
                  baseSha: "a".repeat(40),
                  headSha,
                  retainedRef: `refs/wallie/checkpoints/${runId}/${headSha}`,
                  runId,
                  bytes,
                  sha256: createHash("sha256").update(bytes).digest("hex"),
                },
                context,
              )
            : readRetainedSourceRefInSandbox(
                { ...remote, ref: "refs/wallie/x", signal: new AbortController().signal },
                context,
              );
        await delivery.catch(() => undefined);
        expect(calls).toBeGreaterThan(0);
        expect(disposals).toEqual(["helper"]);
      }),
      { numRuns: 200 },
    );
  });
});
