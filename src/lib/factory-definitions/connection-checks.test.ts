import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

import { compileFactoryDefinition } from "./compiler";
import { factoryConnectionCheckStatus } from "./connection-check-contracts";
import { loadSandboxConnectionFactoryChecks } from "./connection-checks";
import type { FactoryDefinitionCatalog } from "./references";

const mocks = vi.hoisted(() => ({ latest: vi.fn() }));
vi.mock("@/lib/sandbox-capabilities/definition-check", () => ({
  getDefinitionRuntimeCheck: mocks.latest,
}));

const workspaceId = "54300000-0003-4000-8000-000000000001";
const pipelineId = "54300000-0003-4000-8000-000000000002";
const repositoryId = "54300000-0003-4000-8000-000000000003";
const alphaId = "54300000-0003-4000-8000-00000000000a";
const betaId = "54300000-0003-4000-8000-00000000000b";
const gammaId = "54300000-0003-4000-8000-00000000000c";
const alphaRevisionId = "54300000-0003-4000-8000-0000000000a1";
const betaRevisionId = "54300000-0003-4000-8000-0000000000b1";
const betaDraftId = "54300000-0003-4000-8000-0000000000b2";
const stageId = "54300000-0003-4000-8000-000000000007";
const reviewStageId = "54300000-0003-4000-8000-000000000008";
const currentRevision = "54300000-0003-4000-8000-0000000000e2";

const catalog: FactoryDefinitionCatalog = {
  workspaceId,
  pipelines: [{ id: pipelineId, workspaceId }],
  repositories: [{ id: repositoryId, workspaceId }],
  executionPolicyRevisions: [],
  deliveryPolicyRevisions: [],
  approvers: [],
  skills: [],
  tools: [],
  sandboxProviders: ["e2b", "vercel"],
};
const agent = { provider: "claude-code", model: "claude-sonnet-4-6" } as const;
const reviewAgent = { provider: "codex", model: "gpt-5.6-sol" } as const;

function compiled(
  sandboxProvider: "e2b" | "vercel",
  reviewRuntime = false,
  repository = repositoryId,
) {
  const result = compileFactoryDefinition(
    {
      kind: "structured",
      value: {
        schemaVersion: 1,
        kind: "serial",
        pipeline: pipelineId,
        repository,
        sandboxProvider,
        agent: {
          ...agent,
          concurrencyLimit: 1,
          stallTimeoutMs: 60_000,
          maxRetries: 1,
          maxTurns: 5,
        },
        stages: [
          { id: stageId, slug: "build", name: "Build", anyoneCanApprove: true },
          ...(reviewRuntime
            ? [
                {
                  id: reviewStageId,
                  slug: "review",
                  name: "Review",
                  anyoneCanApprove: true,
                  agent: { ...reviewAgent },
                },
              ]
            : []),
        ],
      },
    },
    { ...catalog, repositories: [{ id: repository, workspaceId }] },
  );
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return { canonical_digest: result.canonicalDigest, definition_json: result.definitionJson };
}

type Fixture = {
  connection: { connection_revision: string; status: string } | null;
  factories: Array<{ id: string; name: string; is_default: boolean }>;
  activations: Record<string, { activation_number: number; revision_id: string }>;
  revisions: Record<string, { id: string; canonical_digest: string; definition_json: string }>;
  drafts: Record<string, { id: string; canonical_digest: string; definition_json: string }>;
};

function testClient(fixture: Fixture) {
  const requested: string[] = [];
  const client = createClient<Database>("http://localhost:9999", "test-anon", {
    global: {
      fetch: async (input: string | Request | URL) => {
        const url = new URL(input instanceof Request ? input.url : input);
        const table = url.pathname.split("/").pop()!;
        requested.push(table);
        expect(url.searchParams.get("workspace_id")).toBe(`eq.${workspaceId}`);
        const factoryId = url.searchParams.get("factory_id")?.replace(/^eq\./, "") ?? "";
        switch (table) {
          case "factories": {
            expect(url.searchParams.get("status")).toBe("eq.active");
            // PostgREST answers with at most 1,000 rows, however many match.
            const offset = Number(url.searchParams.get("offset") ?? 0);
            const limit = Math.min(1_000, Number(url.searchParams.get("limit") ?? 1_000));
            return Response.json(fixture.factories.slice(offset, offset + limit));
          }
          case "workspace_e2b_sandbox_connections":
            // Only preview columns: never credential material.
            expect(url.searchParams.get("select")).toBe("connection_revision,status");
            return Response.json(fixture.connection ? [fixture.connection] : []);
          case "factory_definition_activations": {
            const row = fixture.activations[factoryId];
            return Response.json(row ? [row] : []);
          }
          case "factory_definition_revisions": {
            const row = fixture.revisions[factoryId];
            return Response.json(row ? [row] : []);
          }
          case "factory_definition_drafts": {
            const row = fixture.drafts[factoryId];
            return Response.json(row ? [{ ...row, settings_metadata: {}, created_at: "" }] : []);
          }
          case "github_repositories": {
            // The gateway refuses a longer request line.
            if (url.href.length > 8_000) return Response.json({ message: "" }, { status: 414 });
            const ids = url.searchParams.get("id")!.slice("in.(".length, -1).split(",");
            return Response.json(
              ids.map((id) => ({ id, full_name: id === repositoryId ? "acme/app" : `acme/${id}` })),
            );
          }
          default:
            throw new Error(`Unexpected table ${table}`);
        }
      },
    },
  });
  return { client, requested };
}

const e2bLive = compiled("e2b");
const vercelLive = compiled("vercel");
const e2bDraft = compiled("e2b", true);

function fixture(overrides: Partial<Fixture> = {}): Fixture {
  return {
    connection: { connection_revision: currentRevision, status: "connected" },
    factories: [
      { id: alphaId, name: "Alpha", is_default: true },
      { id: betaId, name: "Beta", is_default: false },
      { id: gammaId, name: "Gamma", is_default: false },
    ],
    activations: {
      [alphaId]: { activation_number: 3, revision_id: alphaRevisionId },
      [betaId]: { activation_number: 1, revision_id: betaRevisionId },
      [gammaId]: { activation_number: 2, revision_id: alphaRevisionId },
    },
    revisions: {
      [alphaId]: { id: alphaRevisionId, ...e2bLive },
      [betaId]: { id: betaRevisionId, ...vercelLive },
      [gammaId]: { id: alphaRevisionId, ...vercelLive },
    },
    drafts: {
      // Alpha's draft matches its live release, so only the release is listed.
      [alphaId]: { id: "54300000-0003-4000-8000-0000000000a2", ...e2bLive },
      [betaId]: { id: betaDraftId, ...e2bDraft },
    },
    ...overrides,
  };
}

function check(status: "success" | "error" | "running", revision = currentRevision) {
  return {
    capabilities: {},
    checkedAt: "2026-12-01T00:00:00.000Z",
    errorText: null,
    githubRepositoryId: repositoryId,
    id: `check-${status}-${revision}`,
    sandboxConnectionRevision: revision,
    sandboxProvider: "e2b" as const,
    sandboxVercelProjectId: null,
    sandboxVercelTeamId: null,
    status,
  };
}

beforeEach(() => vi.resetAllMocks());

describe("loadSandboxConnectionFactoryChecks", () => {
  it("lists factories whose live release or draft runs on the provider, with each runtime", async () => {
    mocks.latest.mockResolvedValue(null);
    const { client, requested } = testClient(fixture());

    const result = await loadSandboxConnectionFactoryChecks({
      client,
      workspaceId,
      provider: "e2b",
    });

    expect(requested).not.toContain("workspace_vercel_sandbox_connections");
    expect(result).toMatchObject({
      connectionRevision: currentRevision,
      hasFactoryDefinitions: true,
    });
    expect(result.factories).toEqual([
      {
        id: alphaId,
        name: "Alpha",
        definitions: [
          {
            kind: "revision",
            id: alphaRevisionId,
            activationNumber: 3,
            repository: { id: repositoryId, fullName: "acme/app" },
            runtimes: [
              {
                ...agent,
                isDefinitionAgent: true,
                stageNames: ["Build"],
                latestCheck: null,
              },
            ],
          },
        ],
      },
      {
        id: betaId,
        name: "Beta",
        definitions: [
          {
            kind: "draft",
            id: betaDraftId,
            activationNumber: null,
            repository: { id: repositoryId, fullName: "acme/app" },
            runtimes: [
              expect.objectContaining({ ...agent, isDefinitionAgent: true, stageNames: ["Build"] }),
              expect.objectContaining({
                ...reviewAgent,
                isDefinitionAgent: false,
                stageNames: ["Review"],
              }),
            ],
          },
        ],
      },
    ]);
    expect(mocks.latest).toHaveBeenCalledWith({
      client,
      workspaceId,
      repositoryId,
      definitionDigest: e2bDraft.canonical_digest,
      agent: reviewAgent,
      connection: { provider: "e2b", revision: currentRevision },
    });
  });

  it("returns each runtime's own latest check", async () => {
    const checks = [
      check("success", "54300000-0003-4000-8000-0000000000e1"),
      check("success"),
      check("error"),
    ];
    for (const latest of checks) mocks.latest.mockResolvedValueOnce(latest);
    const { client } = testClient(fixture());

    const result = await loadSandboxConnectionFactoryChecks({
      client,
      workspaceId,
      provider: "e2b",
    });

    const latest = result.factories.flatMap(({ definitions }) =>
      definitions.flatMap(({ runtimes }) => runtimes.map(({ latestCheck }) => latestCheck)),
    );
    expect(latest).toEqual(checks);
  });

  it("includes a factory listed after the first 1,000", async () => {
    mocks.latest.mockResolvedValue(null);
    const base = fixture();
    const others = Array.from({ length: 1_000 }, (_, index) => ({
      id: `54300000-0003-4000-8000-1${String(index).padStart(11, "0")}`,
      name: `Before ${index}`,
      is_default: false,
    }));
    const { client } = testClient({ ...base, factories: [...others, ...base.factories] });

    const result = await loadSandboxConnectionFactoryChecks({
      client,
      workspaceId,
      provider: "e2b",
    });

    expect(result.factories.map(({ name }) => name)).toEqual(["Alpha", "Beta"]);
  });

  it("names the repository of every factory, however many repositories there are", async () => {
    mocks.latest.mockResolvedValue(null);
    const id = (kind: number, index: number) =>
      `54300000-0003-4000-8000-${kind}${String(index).padStart(11, "0")}`;
    const factories = Array.from({ length: 250 }, (_, index) => ({
      id: id(1, index),
      name: `Factory ${index}`,
      is_default: false,
    }));
    const drafts = Object.fromEntries(
      factories.map((factory, index) => [
        factory.id,
        { id: id(2, index), ...compiled("e2b", false, id(3, index)) },
      ]),
    );
    const { client } = testClient(fixture({ activations: {}, drafts, factories, revisions: {} }));

    const result = await loadSandboxConnectionFactoryChecks({
      client,
      workspaceId,
      provider: "e2b",
    });

    expect(result.factories.map(({ definitions }) => definitions[0]!.repository.fullName)).toEqual(
      factories.map((_, index) => `acme/${id(3, index)}`),
    );
  });

  it("reports a legacy workspace with no factory definition", async () => {
    const { client } = testClient(fixture({ activations: {}, revisions: {}, drafts: {} }));

    await expect(
      loadSandboxConnectionFactoryChecks({ client, workspaceId, provider: "e2b" }),
    ).resolves.toEqual({
      connectionRevision: currentRevision,
      hasFactoryDefinitions: false,
      factories: [],
    });
    expect(mocks.latest).not.toHaveBeenCalled();
  });

  it("returns no connected revision when the provider is not connected", async () => {
    mocks.latest.mockResolvedValue(check("success"));
    const { client } = testClient(
      fixture({ connection: { connection_revision: currentRevision, status: "error" } }),
    );

    const result = await loadSandboxConnectionFactoryChecks({
      client,
      workspaceId,
      provider: "e2b",
    });

    expect(result.connectionRevision).toBeNull();
  });
});

describe("factoryConnectionCheckStatus", () => {
  const connection = { provider: "e2b" as const, revision: currentRevision };

  it.each([
    [null, "never_run"],
    [check("running", "older"), "running"],
    [check("success"), "passing"],
    [check("error"), "failed"],
    [check("success", "older"), "stale"],
    [check("error", "older"), "stale"],
    [{ ...check("success"), sandboxProvider: "vercel" as const }, "stale"],
  ] as const)("classifies %o as %s", (latest, status) => {
    expect(factoryConnectionCheckStatus(latest, connection)).toBe(status);
  });

  it("treats a finished check as stale when the provider is not connected", () => {
    expect(
      factoryConnectionCheckStatus(check("success"), { provider: "e2b", revision: null }),
    ).toBe("stale");
  });
});
