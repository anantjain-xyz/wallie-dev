import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  mutateFactoryDefinition: vi.fn(),
  latestFactoryDraft: vi.fn(),
  selectCurrentFactoryActivation: vi.fn(),
  selectStoredFactoryDefinition: vi.fn(),
  readVerifiedFactoryDefinition: vi.fn(),
  factoryDefinitionFromBundle: vi.fn(),
}));

vi.mock("@/lib/factory-definitions/mutations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/factory-definitions/mutations")>()),
  mutateFactoryDefinition: mocks.mutateFactoryDefinition,
}));
vi.mock("@/lib/factory-definitions/settings-persistence", () => ({
  latestFactoryDraft: mocks.latestFactoryDraft,
}));
vi.mock("@/lib/factory-definitions/storage", () => ({
  selectCurrentFactoryActivation: mocks.selectCurrentFactoryActivation,
  selectStoredFactoryDefinition: mocks.selectStoredFactoryDefinition,
}));
vi.mock("@/lib/factory-definitions/stored-definition", () => ({
  readVerifiedFactoryDefinition: mocks.readVerifiedFactoryDefinition,
  factoryDefinitionFromBundle: mocks.factoryDefinitionFromBundle,
}));
vi.mock("@/lib/factory-definitions/editor", () => ({ loadFactoryEditorSnapshot: vi.fn() }));

import { createRoutingDraft } from "./draft";

const fixtureId = (n: number) => `56600000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const candidate = {
  definition_revision_id: fixtureId(1),
  definition_digest: "c".repeat(64),
  qualification_id: fixtureId(2),
  canonical_model_key: "openai/gpt-5.5",
  harness: "codex",
  worker_runtime: "node",
};
const request = {
  requestId: fixtureId(3),
  candidateKey: "a".repeat(64),
  scorerRevisionId: fixtureId(4),
  suiteRevisionId: fixtureId(5),
  taskClass: { slug: "build", name: "Build" },
  constraints: {
    qualityFloorBps: 8_000,
    minResolvedTrials: 5,
    maxMeanCostUsd: null,
    maxLatencyMs: null,
    minConfidenceBps: null,
  },
};

const nullFilters: Array<[table: string, column: string]> = [];

function query(table: string, data: unknown) {
  const chain = {
    select: () => chain,
    eq: () => chain,
    is: (column: string, value: null) => {
      if (value === null) nullFilters.push([table, column]);
      return chain;
    },
    maybeSingle: async () => ({ data, error: null }),
  };
  return chain;
}

function scope(selected = candidate) {
  const admin = {
    from: (table: string) =>
      query(table, table === "factory_benchmark_experiment_candidates" ? selected : null),
  };
  return {
    admin,
    workspaceId: fixtureId(6),
    factoryId: fixtureId(7),
    actorUserId: fixtureId(8),
    experimentId: fixtureId(9),
  } as unknown as Parameters<typeof createRoutingDraft>[0];
}

function withPolicy(version: 1 | 2) {
  mocks.factoryDefinitionFromBundle.mockReturnValue({
    stages: [
      { id: fixtureId(20), slug: "plan", name: "Plan" },
      { id: fixtureId(21), slug: "build", name: "Build" },
    ],
    modelRouting: { version, taskClasses: [], rules: [], onUnmatched: { kind: "escalate" } },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.selectCurrentFactoryActivation.mockResolvedValue({
    data: { activation_number: 2, revision_id: fixtureId(10) },
    error: null,
  });
  mocks.latestFactoryDraft.mockResolvedValue({
    data: { id: fixtureId(11), definition_json: "{}", canonical_digest: "d".repeat(64) },
    error: null,
  });
  mocks.selectStoredFactoryDefinition.mockResolvedValue({
    data: { definition_json: "{}", canonical_digest: candidate.definition_digest },
    error: null,
  });
  mocks.readVerifiedFactoryDefinition.mockReturnValue({
    implementationAgent: { agentId: fixtureId(12) },
  });
  mocks.mutateFactoryDefinition.mockResolvedValue({
    ok: true,
    result: { draft: { id: fixtureId(13), canonicalDigest: "e".repeat(64) } },
  });
});

describe("benchmark routing drafts", () => {
  it("looks up a request only among the receipts requests wrote, not carried copies", async () => {
    nullFilters.length = 0;
    withPolicy(2);
    await createRoutingDraft(scope(), request);
    expect(nullFilters).toEqual([["factory_routing_draft_evidence", "carried_from_draft_id"]]);
  });

  it("keeps a per-stage policy at version 2 for a class named after a stage", async () => {
    withPolicy(2);
    await expect(createRoutingDraft(scope(), request)).resolves.toMatchObject({ ok: true });
    const [{ command }] = mocks.mutateFactoryDefinition.mock.calls[0]!;
    expect(command.source.value.modelRouting).toMatchObject({
      version: 2,
      taskClasses: [{ slug: "build", name: "Build" }],
    });
  });

  it("drafts a rule for an OpenRouter candidate", async () => {
    withPolicy(2);
    const modelKey = "openrouter/deepseek/deepseek-chat-v3.1";
    await expect(
      createRoutingDraft(
        scope({ ...candidate, canonical_model_key: modelKey, harness: "opencode" }),
        request,
      ),
    ).resolves.toMatchObject({ ok: true });
    const [{ command }] = mocks.mutateFactoryDefinition.mock.calls[0]!;
    expect(command.source.value.modelRouting.rules).toMatchObject([
      { configuration: { modelKey, harness: "opencode" } },
    ]);
  });

  it("refuses a per-stage class that names no stage and lists the stage slugs", async () => {
    withPolicy(2);
    await expect(
      createRoutingDraft(scope(), { ...request, taskClass: { slug: "deploy", name: "Deploy" } }),
    ).resolves.toEqual({
      ok: false,
      status: 422,
      error:
        'Per-stage routing matches a task class to the stage with the same slug, and no stage uses "deploy". Use one of this definition\'s stage slugs: "plan", "build".',
    });
    expect(mocks.mutateFactoryDefinition).not.toHaveBeenCalled();
  });

  it("keeps a session-wide policy at version 1 for any class slug", async () => {
    withPolicy(1);
    await createRoutingDraft(scope(), {
      ...request,
      taskClass: { slug: "deploy", name: "Deploy" },
    });
    const [{ command }] = mocks.mutateFactoryDefinition.mock.calls[0]!;
    expect(command.source.value.modelRouting.version).toBe(1);
  });
});
