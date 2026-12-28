import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

import {
  readFactoryDefinitionCapabilityCheck,
  startFactoryDefinitionCapabilityCheck,
} from "./capability-checks";
import { compileFactoryDefinition } from "./compiler";
import type { FactoryDefinitionCatalog } from "./references";
import { serializeFactoryDefinition } from "./serialization";

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  complete: vi.fn(),
  latest: vi.fn(),
  catalog: vi.fn(),
}));
vi.mock("@/lib/sandbox-capabilities/server", () => ({
  startSandboxCapabilityCheck: mocks.start,
  completeSandboxCapabilityCheck: mocks.complete,
}));
vi.mock("@/lib/sandbox-capabilities/definition-check", () => ({
  getDefinitionRuntimeCheck: mocks.latest,
}));
vi.mock("./authority", () => ({ loadFactoryDefinitionCatalog: mocks.catalog }));
const workspaceId = "54200000-0003-4000-8000-000000000001";
const pipelineId = "54200000-0003-4000-8000-000000000002";
const repositoryId = "54200000-0003-4000-8000-000000000003";
const factoryId = "54200000-0003-4000-8000-000000000004";
const actorUserId = "54200000-0003-4000-8000-000000000005";
const writableRepositoryId = "54200000-0003-4000-8000-000000000008";
const readContextRepositoryId = "54200000-0003-4000-8000-000000000009";
const target = { kind: "revision", id: "54200000-0003-4000-8000-000000000006" } as const;
const catalog: FactoryDefinitionCatalog = {
  workspaceId,
  pipelines: [{ id: pipelineId, workspaceId }],
  repositories: [repositoryId, writableRepositoryId, readContextRepositoryId].map((id) => ({
    id,
    workspaceId,
  })),
  executionPolicyRevisions: [],
  deliveryPolicyRevisions: [],
  approvers: [],
  skills: [],
  tools: [],
  sandboxProviders: ["daytona"],
};
const agent = { provider: "claude-code", model: "claude-sonnet-4-6" };
const connection = { provider: "daytona", revision: "54200000-0003-4000-8000-00000000000c" };
const compiled = compileFactoryDefinition(
  {
    kind: "structured",
    value: {
      schemaVersion: 1,
      kind: "serial",
      pipeline: pipelineId,
      repository: repositoryId,
      writableRepositories: [writableRepositoryId],
      readContextRepositories: [readContextRepositoryId],
      sandboxProvider: "daytona",
      agent: { ...agent, concurrencyLimit: 1, stallTimeoutMs: 60_000, maxRetries: 1, maxTurns: 5 },
      stages: [
        {
          id: "54200000-0003-4000-8000-000000000007",
          slug: "review-design",
          name: "Review design",
          anyoneCanApprove: true,
        },
      ],
    },
  },
  catalog,
);
if (!compiled.ok) throw new Error("The stored candidate fixture must compile.");
const stored = {
  canonical_digest: compiled.canonicalDigest,
  definition_json: compiled.definitionJson,
};

function testClient(saved = stored) {
  return createClient<Database>("http://localhost:9999", "test-service-role", {
    global: {
      fetch: async (input: string | Request | URL) => {
        const url = new URL(input instanceof Request ? input.url : input);
        expect(url.searchParams.get("workspace_id")).toBe(`eq.${workspaceId}`);
        if (url.pathname.endsWith("/factories")) return Response.json([{ id: factoryId }]);
        if (url.pathname.endsWith("/workspace_daytona_sandbox_connections"))
          return Response.json([{ connection_revision: connection.revision, status: "connected" }]);
        expect(url.pathname).toMatch(/\/factory_definition_revisions$/);
        expect(url.searchParams.get("factory_id")).toBe(`eq.${factoryId}`);
        expect(url.searchParams.get("id")).toBe(`eq.${target.id}`);
        return Response.json([saved]);
      },
    },
  });
}

describe("saved factory capability checks", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.catalog.mockResolvedValue(catalog);
  });

  it("reserves and completes the saved runtime, digest, and exact connection revision", async () => {
    const admin = testClient();
    const check = {
      id: "check-1",
      checkedAt: "2026-12-01T00:00:00.000Z",
      status: "running",
      sandboxConnectionRevision: "reserved-connection",
    };
    const repository = { id: repositoryId };
    mocks.start.mockResolvedValue({ check, repository });
    const result = await startFactoryDefinitionCapabilityCheck({
      admin,
      workspaceId,
      actorUserId,
      target,
    });
    expect(result).toMatchObject({ ok: true, check });
    if (!result.ok) return;
    const candidate = {
      definitionDigest: compiled.canonicalDigest,
      executionIdentity: "human",
      sandboxProvider: "daytona",
      agent,
    };
    expect(mocks.start).toHaveBeenCalledWith({
      admin,
      workspaceId,
      repositoryId,
      candidate: { ...candidate, actorUserId },
    });
    expect(mocks.complete).not.toHaveBeenCalled();
    await result.complete();
    expect(mocks.complete).toHaveBeenCalledWith({
      admin,
      workspaceId,
      userId: actorUserId,
      checkId: check.id,
      repository,
      startedAt: check.checkedAt,
      candidate: { ...candidate, connectionRevision: "reserved-connection" },
    });
  });

  it("derives service principal probe identity from the verified saved grant", async () => {
    const grantBundle = {
      ...compiled.bundle,
      executionGrant: { id: "54200000-0003-4000-8000-000000000010", version: 2 },
      executionPolicyRevisionId: "54200000-0003-4000-8000-000000000011",
    };
    delete grantBundle.writableRepositoryIds;
    const grantDefinition = serializeFactoryDefinition(grantBundle);
    const admin = testClient({
      canonical_digest: grantDefinition.canonicalDigest,
      definition_json: grantDefinition.definitionJson,
    });
    const check = { id: "check-1", sandboxConnectionRevision: "reserved-connection" };
    mocks.start.mockResolvedValue({ check, repository: { id: repositoryId } });

    const result = await startFactoryDefinitionCapabilityCheck({
      admin,
      workspaceId,
      target,
      actorUserId,
    });
    expect(result).toMatchObject({ ok: true, check });
    if (!result.ok) return;
    await result.complete();

    expect(mocks.start).toHaveBeenCalledWith(
      expect.objectContaining({
        candidate: expect.objectContaining({
          definitionDigest: grantDefinition.canonicalDigest,
          executionIdentity: "service-principal",
        }),
      }),
    );
    expect(mocks.complete).toHaveBeenCalledWith(
      expect.objectContaining({
        candidate: expect.objectContaining({
          connectionRevision: "reserved-connection",
          definitionDigest: grantDefinition.canonicalDigest,
          executionIdentity: "service-principal",
        }),
      }),
    );
  });

  it("reads the check of the saved digest and runtime on the connected sandbox", async () => {
    const admin = testClient();
    mocks.latest.mockResolvedValue(null);
    await expect(
      readFactoryDefinitionCapabilityCheck({ admin, workspaceId, target }),
    ).resolves.toEqual({ ok: true, check: null });
    expect(mocks.latest).toHaveBeenCalledWith({
      client: admin,
      workspaceId,
      repositoryId,
      definitionDigest: compiled.canonicalDigest,
      agent,
      connection,
    });
  });

  it("starts and reads a check for a declared stage runtime only", async () => {
    const stageRuntime = { provider: "codex", model: "gpt-5.5" } as const;
    const stageBundle = {
      ...compiled.bundle,
      stages: compiled.bundle.stages.map((stage) => ({
        ...stage,
        agent: { ...stageRuntime, effort: "high" as const },
      })),
    };
    const stageDefinition = serializeFactoryDefinition(stageBundle);
    const admin = testClient({
      canonical_digest: stageDefinition.canonicalDigest,
      definition_json: stageDefinition.definitionJson,
    });
    const check = { id: "check-1", sandboxConnectionRevision: "reserved-connection" };
    mocks.start.mockResolvedValue({ check, repository: { id: repositoryId } });
    mocks.latest.mockResolvedValue(check);

    await expect(
      startFactoryDefinitionCapabilityCheck({
        admin,
        workspaceId,
        target,
        actorUserId,
        runtime: stageRuntime,
      }),
    ).resolves.toMatchObject({ ok: true, check });
    expect(mocks.start).toHaveBeenCalledWith(
      expect.objectContaining({
        candidate: expect.objectContaining({
          agent: stageRuntime,
          definitionDigest: stageDefinition.canonicalDigest,
        }),
      }),
    );
    await expect(
      readFactoryDefinitionCapabilityCheck({ admin, workspaceId, target, runtime: stageRuntime }),
    ).resolves.toEqual({ ok: true, check });
    expect(mocks.latest).toHaveBeenLastCalledWith(expect.objectContaining({ agent: stageRuntime }));
    // Without a runtime the definition agent is still the default.
    await readFactoryDefinitionCapabilityCheck({ admin, workspaceId, target });
    expect(mocks.latest).toHaveBeenLastCalledWith(expect.objectContaining({ agent }));

    mocks.start.mockClear();
    mocks.latest.mockClear();
    const undeclared = { provider: "cursor", model: "composer-1" } as const;
    await expect(
      startFactoryDefinitionCapabilityCheck({
        admin,
        workspaceId,
        target,
        actorUserId,
        runtime: undeclared,
      }),
    ).resolves.toMatchObject({ ok: false, status: 422 });
    await expect(
      readFactoryDefinitionCapabilityCheck({ admin, workspaceId, target, runtime: undeclared }),
    ).resolves.toMatchObject({ ok: false, status: 422 });
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.latest).not.toHaveBeenCalled();
  });

  it("reserves and reads an alternate writer's own pinned runtime check", async () => {
    const admin = testClient();
    const scope = { admin, workspaceId, target, repositoryId: writableRepositoryId };
    const check = { status: "running", githubRepositoryId: writableRepositoryId };
    mocks.start.mockResolvedValue({ check, repository: { id: writableRepositoryId } });
    mocks.latest.mockResolvedValue(check);
    await expect(
      startFactoryDefinitionCapabilityCheck({ ...scope, actorUserId }),
    ).resolves.toMatchObject({ ok: true, check });
    await expect(readFactoryDefinitionCapabilityCheck(scope)).resolves.toEqual({ ok: true, check });
    expect(mocks.start).toHaveBeenCalledWith({
      admin,
      workspaceId,
      repositoryId: writableRepositoryId,
      candidate: {
        actorUserId,
        agent,
        definitionDigest: compiled.canonicalDigest,
        executionIdentity: "human",
        sandboxProvider: "daytona",
      },
    });
    expect(mocks.latest).toHaveBeenCalledWith({
      client: admin,
      workspaceId,
      repositoryId: writableRepositoryId,
      definitionDigest: compiled.canonicalDigest,
      agent,
      connection,
    });
  });

  it("rejects both starting and reading a check for read-only context", async () => {
    const scope = {
      admin: testClient(),
      workspaceId,
      target,
      repositoryId: readContextRepositoryId,
    };
    await expect(
      startFactoryDefinitionCapabilityCheck({ ...scope, actorUserId }),
    ).resolves.toMatchObject({ ok: false, status: 422 });
    await expect(readFactoryDefinitionCapabilityCheck(scope)).resolves.toMatchObject({
      ok: false,
      status: 422,
    });
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.latest).not.toHaveBeenCalled();
  });

  // The saved bytes are checked as they are; the live catalog is never consulted.
  it("checks a healthy writer when another saved repository is unavailable", async () => {
    const selectedId = writableRepositoryId;
    mocks.catalog.mockResolvedValue({
      ...catalog,
      repositories: catalog.repositories.filter(({ id }) => id !== repositoryId),
    });
    const admin = testClient();
    const repository = { id: selectedId };
    const check = { status: "running", githubRepositoryId: selectedId };
    mocks.start.mockResolvedValue({ check, repository });

    await expect(
      startFactoryDefinitionCapabilityCheck({
        admin,
        workspaceId,
        actorUserId,
        target,
        repositoryId: selectedId,
      }),
    ).resolves.toMatchObject({ ok: true, check });
    expect(mocks.start).toHaveBeenCalledWith({
      admin,
      workspaceId,
      repositoryId: selectedId,
      candidate: {
        actorUserId,
        agent,
        definitionDigest: stored.canonical_digest,
        executionIdentity: "human",
        sandboxProvider: "daytona",
      },
    });
  });

  it("rejects saved definition bytes that do not match their recorded digest", async () => {
    const scope = {
      admin: testClient({ ...stored, definition_json: `\n${stored.definition_json}` }),
      workspaceId,
      target,
    };
    await expect(
      startFactoryDefinitionCapabilityCheck({ ...scope, actorUserId }),
    ).resolves.toMatchObject({ ok: false, status: 422 });
    await expect(readFactoryDefinitionCapabilityCheck(scope)).resolves.toMatchObject({
      ok: false,
      status: 422,
    });
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.latest).not.toHaveBeenCalled();
  });
});
