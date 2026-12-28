import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Constants } from "@/lib/supabase/database.types";

import { processPipelineJob } from "./processor";
import { PipelineWorld, type Row } from "./processor-world.fixtures";

const current = vi.hoisted(() => ({ world: undefined as unknown }));
const world = () => current.world as PipelineWorld;

vi.mock("@/lib/agent-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agent-runner")>()),
  createAgentRunner: () => world().createRunner(),
}));
vi.mock("@/lib/sandbox", () => ({
  createSessionSandbox: (input: Parameters<PipelineWorld["createSandbox"]>[0]) =>
    world().createSandbox(input),
  resolveSandboxImplementation: () => world().sandboxProvider,
  stopSandboxById: (id: string) => world().stopSandboxById(id),
}));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadRequiredWorkspaceSandboxConnection: async () => {
    await world().step("load sandbox connection");
    return {
      connection: {
        credentials: { projectId: "project-1", teamId: "team-1", token: "connection-token" },
        provider: "vercel",
        revision: "revision-1",
      },
      provider: "vercel",
    };
  },
}));
vi.mock("@/lib/sandbox-capabilities/readiness", () => ({
  assertCurrentSandboxCapabilityCheck: () => world().step("check sandbox capabilities"),
}));
vi.mock("@/features/github/sandbox-token", () => ({
  mintSandboxRepositoryToken: async () => {
    await world().step("mint repository token");
    return world().installationToken;
  },
}));
vi.mock("@/lib/worker/wake", () => ({ wakeWorker: async () => undefined }));
vi.mock("./auto-approve-plan", () => ({ maybeAutoApprovePlanStage: async () => undefined }));
vi.mock("./canonical-pr-publisher", () => ({
  drainCanonicalPullRequests: async () => ({ failed: 0 }),
}));
vi.mock("@/lib/sandbox/checkout", async (original) => ({
  ...(await original<typeof import("@/lib/sandbox/checkout")>()),
  checkoutSandboxCheckpoint: () => world().step("check out input"),
}));
vi.mock("./source-checkpoint", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./source-checkpoint")>()),
  captureCommittedSourceCheckpoint: () => world().captureSource("committed"),
  captureSourceCheckpoint: () => world().captureSource("working tree"),
  readSourceBase: () => world().readHead(),
}));
vi.mock("./source-delivery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./source-delivery")>()),
  prepareSourceDelivery: (input: Parameters<PipelineWorld["prepareDelivery"]>[0]) =>
    world().prepareDelivery(input),
}));
vi.mock("./checkpoint-publication", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./checkpoint-publication")>()),
  publishSessionCheckpoint: (input: Parameters<PipelineWorld["publish"]>[0]) =>
    world().publish(input),
}));

const START = "rpc start_session_job_attempt";
const RUNNABLE = ["started", "running"];

/** `ownedElsewhere`: another start of the same claim has an active run, which must not be taken over. */
function run(target: PipelineWorld, ownedElsewhere = false) {
  current.world = target;
  const { client } = target.database;
  const database = client as unknown as { rpc(name: string, args: Row): PromiseLike<unknown> };
  // supabase/tests/superseded_work_invariants.sql proves this rule for the real function.
  const guarded = async (name: string, args: Row) => {
    if (`rpc ${name}` !== START || RUNNABLE.includes(target.job.status))
      return database.rpc(name, args);
    if (ownedElsewhere) await database.rpc(name, args);
    return { data: null, error: null };
  };
  const admin = { ...client, rpc: guarded } as unknown as typeof client;
  return processPipelineJob({ admin, job: target.job });
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("a claimed job", () => {
  // Fix: 24febae2 (#229)
  it("gets a sandbox and an agent only if it is still started or running when its run starts, whenever before that it changed", async () => {
    const clean = new PipelineWorld();
    expect((await run(clean)).result).toBe("success");
    const beforeStart = clean.steps.indexOf(START);

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...Constants.public.Enums.agent_job_status),
        fc.nat({ max: beforeStart - 1 }),
        fc.boolean(),
        async (status, changeAt, ownedElsewhere) => {
          const target = new PipelineWorld();
          target.onStep = (_, index) => {
            if (index === changeAt) target.job.status = status;
          };
          let agents = 0;
          const { agent } = target;
          target.agent = (input) => {
            agents += 1;
            return agent(input);
          };
          await run(target, ownedElsewhere);

          const expected = RUNNABLE.includes(status) ? 1 : 0;
          expect({ agents, sandboxes: target.createdSandboxes.length }).toEqual({
            agents: expected,
            sandboxes: expected,
          });
        },
      ),
      { numRuns: 60 },
    );
  });
});
