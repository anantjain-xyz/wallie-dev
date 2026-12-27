import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SANDBOX_PROVIDER_IDS,
  type CreateSessionSandboxInput,
  type SandboxConnection,
  type SandboxProvider,
} from "@/lib/sandbox/types";

import { processPipelineJob } from "./processor";
import { PipelineWorld, type Row } from "./processor-world.fixtures";

const edge = vi.hoisted(() => ({
  connection: undefined as unknown,
  createSandbox: undefined as unknown,
}));

vi.mock("@/lib/sandbox", () => ({
  createSessionSandbox: (request: CreateSessionSandboxInput) =>
    (edge.createSandbox as (request: CreateSessionSandboxInput) => Promise<never>)(request),
  resolveSandboxImplementation: () => "vercel",
  stopSandboxById: async () => false,
}));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadRequiredWorkspaceSandboxConnection: async () => ({
    connection: edge.connection,
    provider: (edge.connection as SandboxConnection).provider,
  }),
}));
vi.mock("@/lib/sandbox-capabilities/readiness", () => ({
  assertCurrentSandboxCapabilityCheck: async () => undefined,
}));
vi.mock("@/features/github/sandbox-token", () => ({
  mintSandboxRepositoryToken: async () => "synthetic-token",
}));

const CONNECTIONS = {
  daytona: { credentials: { apiKey: "daytona-key" }, provider: "daytona", revision: "daytona-1" },
  e2b: { credentials: { apiKey: "e2b-key" }, provider: "e2b", revision: "e2b-1" },
  vercel: {
    credentials: { projectId: "prj_1", teamId: "team_1", token: "vercel-token" },
    provider: "vercel",
    revision: "vercel-1",
  },
} satisfies { [Provider in SandboxProvider]: Extract<SandboxConnection, { provider: Provider }> };

const turn = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("the run that owns a stage sandbox", () => {
  // Fix: 422f5a04 (#178)
  it("names the sandbox, its provider and its connection before setup starts, for every hosted provider", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...SANDBOX_PROVIDER_IDS),
        fc.uuid(),
        fc.nat({ max: 3 }),
        async (provider, sandboxId, writeTurns) => {
          const connection = CONNECTIONS[provider];
          const world = new PipelineWorld();
          // A row update lands only after `writeTurns` turns.
          world.onStep = async (name) => {
            if (!name.startsWith("update ")) return;
            for (let i = 0; i < writeTurns; i += 1) await turn();
          };
          const ownersAtSetup: Row[] = [];
          edge.connection = connection;
          edge.createSandbox = async (request: CreateSessionSandboxInput) => {
            await request.onSandboxCreated?.({ provider, sandboxId });
            // What a worker that dies during clone or install leaves behind.
            ownersAtSetup.push({ ...world.run });
            throw new Error("The worker died during setup");
          };

          await processPipelineJob({ admin: world.database.client, job: world.job }).catch(
            () => undefined,
          );

          const vercel = provider === "vercel" ? CONNECTIONS.vercel.credentials : null;
          expect(ownersAtSetup).toEqual([
            expect.objectContaining({
              sandbox_connection_revision: connection.revision,
              sandbox_id: sandboxId,
              sandbox_provider: provider,
              sandbox_vercel_project_id: vercel?.projectId ?? null,
              sandbox_vercel_team_id: vercel?.teamId ?? null,
            }),
          ]);
        },
      ),
      { numRuns: 40 },
    );
  });
});
