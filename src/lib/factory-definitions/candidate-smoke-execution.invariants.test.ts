import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import type { SandboxConnection, SandboxExecHandle, SandboxHandle } from "@/lib/sandbox/types";

const driver = vi.hoisted(() => ({
  sandbox: undefined as unknown,
  stopped: [] as string[],
}));
vi.mock("@/lib/sandbox", () => ({
  createUtilitySandbox: async (input: {
    onSandboxCreated?: (created: { sandboxId: string }) => Promise<void>;
  }) => {
    await input.onSandboxCreated?.({ sandboxId: "sandbox" });
    return driver.sandbox;
  },
  stopSandboxById: async (sandboxId: string) => driver.stopped.push(sandboxId),
}));
vi.mock("@/lib/workspaces/resource-operations", async (original) => ({
  ...(await original<typeof import("@/lib/workspaces/resource-operations")>()),
  reserveWorkspaceSandbox: async () => "operation",
  recordWorkspaceSandbox: async () => true,
  settleWorkspaceResource: async () => undefined,
}));

import {
  acquireCandidateSmokeUtility,
  runCandidateSmokeExecution,
} from "./candidate-smoke-execution";
import { compileFactoryDefinition } from "./compiler";

const id = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

function bundleFor(sandboxProvider: SandboxConnection["provider"], stageCount: number) {
  const compiled = compileFactoryDefinition(
    {
      kind: "structured",
      value: {
        kind: "serial",
        schemaVersion: 1,
        pipeline: id(3),
        repository: id(2),
        sandboxProvider,
        agent: {
          provider: "claude-code",
          model: "claude-sonnet-4-6",
          effort: "high",
          concurrencyLimit: 1,
          stallTimeoutMs: 90_000,
          maxRetries: 1,
          maxTurns: 12,
        },
        stages: Array.from({ length: stageCount }, (_, index) => ({
          id: id(10 + index),
          slug: `stage-${index}`,
          name: `Stage ${index}`,
          promptTemplateMd: "{{session.prompt}}",
        })),
      },
    },
    {
      workspaceId: id(1),
      repositories: [{ id: id(2), workspaceId: id(1) }],
      pipelines: [{ id: id(3), workspaceId: id(1) }],
      skills: [],
      tools: [],
      executionPolicyRevisions: [],
      deliveryPolicyRevisions: [],
      approvers: [],
      sandboxProviders: [sandboxProvider],
    },
  );
  if (!compiled.ok) throw new Error("Invalid serial smoke fixture.");
  return compiled.bundle;
}

type Image = {
  provider: SandboxConnection["provider"];
  /** Major version of the image's own Node; null when it ships none. */
  node: number | null;
  install: "works" | "fails" | "unreachable";
};

/** A bare sandbox whose shell can upgrade Node only when it is asked to install it. */
function bareSandbox({ node, install }: Image) {
  let major = node;
  const finish = (code: number) =>
    ({ exitCode: Promise.resolve(code) }) as unknown as SandboxExecHandle;
  return {
    id: "sandbox",
    exec: async (command: string, args: string[]) => {
      if (command === "node") return finish(major === null ? 127 : major < 22 ? 42 : 0);
      if (install === "unreachable") throw new Error("The sandbox shell is unreachable.");
      if (major !== null && major >= 22) return finish(0);
      if (install === "works" && args.some((arg) => /\bn 22\b/.test(arg))) major = 22;
      return finish(major === 22 ? 0 : 1);
    },
  } as unknown as SandboxHandle;
}

describe("candidate smoke execution invariants", () => {
  // Fix: 0aa025cc (#963)
  it("provisions Node in every acquired utility sandbox before checking it, and reports what the check finds", async () => {
    const image: fc.Arbitrary<Image> = fc.record({
      provider: fc.constantFrom("e2b", "vercel", "daytona"),
      node: fc.constantFrom(null, 16, 18, 20, 22, 24),
      install: fc.oneof(
        { weight: 3, arbitrary: fc.constant("works" as const) },
        fc.constantFrom("fails" as const, "unreachable" as const),
      ),
    });
    await fc.assert(
      fc.asyncProperty(image, fc.integer({ min: 1, max: 4 }), async (from, stageCount) => {
        driver.sandbox = bareSandbox(from);
        driver.stopped = [];
        const result = await runCandidateSmokeExecution({
          bundle: bundleFor(from.provider, stageCount),
          profile: from.provider,
          acquire: (signal) =>
            acquireCandidateSmokeUtility({
              admin: {} as never,
              workspaceId: id(1),
              requestId: id(4),
              connection: { provider: from.provider } as SandboxConnection,
              signal,
            }),
        });

        // Only E2B's bare image needs, and gets, an installed runtime.
        const usable =
          (from.node !== null && from.node >= 22) ||
          (from.provider === "e2b" && from.install === "works");
        expect(result).toMatchObject(
          usable
            ? { status: "passed", evidence: { completedStageCount: stageCount } }
            : {
                status: "unsupported",
                evidence: { reason: "node_unavailable", completedStageCount: 0 },
              },
        );
        expect(driver.stopped).toEqual(["sandbox"]);
      }),
      { numRuns: 100 },
    );
  });
});
