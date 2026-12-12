import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ExecutionRequirements } from "@/lib/execution-policy/contracts";
import type { Database } from "@/lib/supabase/database.types";

import { compileFactoryDefinition } from "./compiler";
import type { FactoryDefinitionCatalog } from "./references";
import { loadFactorySettings, mutateFactorySettings } from "./settings";
import { factoryDefinitionFromBundle } from "./stored-definition";

const mocks = vi.hoisted(() => ({ loadCatalog: vi.fn(), activationRequirements: vi.fn() }));
vi.mock("./authority", () => ({
  loadFactoryDefinitionCatalog: mocks.loadCatalog,
  factoryActivationRequirements: mocks.activationRequirements,
}));

const id = (index: number) => "54200000-0005-4000-8000-" + String(index).padStart(12, "0");
const workspaceId = id(1);
const factoryId = id(2);
const actorUserId = id(3);
const pipelineId = id(4);
const repositoryId = id(5);
const stageId = id(6);
const revisionId = id(7);
const draftId = id(8);
const nextDraftId = id(9);
const nextRevisionId = id(10);
const stagedPolicyId = id(11);
const archivedStageId = id(12);
const requirements: ExecutionRequirements = {
  version: 1,
  maxRepairAttempts: 2,
  maxExecutionMs: 70_000,
  maxTotalTokens: null,
  maxCostUsd: null,
};
const catalog: FactoryDefinitionCatalog = {
  workspaceId,
  pipelines: [{ id: pipelineId, workspaceId }],
  repositories: [{ id: repositoryId, workspaceId }],
  executionPolicyRevisions: [],
  deliveryPolicyRevisions: [],
  skills: [],
  tools: [],
  approvers: [],
  sandboxProviders: ["vercel"],
};

const live = compileFactoryDefinition(
  {
    kind: "structured",
    value: {
      schemaVersion: 1,
      kind: "serial",
      pipeline: pipelineId,
      repository: repositoryId,
      sandboxProvider: "vercel",
      agent: {
        provider: "codex",
        model: "gpt-5.6-sol",
        effort: null,
        concurrencyLimit: 1,
        stallTimeoutMs: 60_000,
        maxRetries: 1,
        maxTurns: 5,
      },
      stages: [{ id: stageId, slug: "prepare", name: "Prepare", anyoneCanApprove: true }],
    },
  },
  catalog,
);
if (!live.ok) throw new Error("The published test fixture must compile.");
const staged = compileFactoryDefinition(
  {
    kind: "structured",
    value: {
      ...factoryDefinitionFromBundle(live.bundle),
      executionPolicy: stagedPolicyId,
      stages: [
        { ...factoryDefinitionFromBundle(live.bundle).stages[0], name: "Prepare candidate" },
      ],
    },
  },
  {
    ...catalog,
    executionPolicyRevisions: [{ id: stagedPolicyId, workspaceId }],
  },
);
if (!staged.ok) throw new Error("The staged policy test fixture must compile.");

function stored(definition: { definitionJson: string; canonicalDigest: string }, targetId: string) {
  return {
    id: targetId,
    definition_json: definition.definitionJson,
    canonical_digest: definition.canonicalDigest,
  };
}

type DraftFixture = ReturnType<typeof stored> & { settings_metadata: unknown };
const publishedFixture = { ...stored(live, revisionId), source_draft_id: null };
const existingDraft: DraftFixture = {
  ...stored(staged, draftId),
  settings_metadata: {
    executionPolicy: { id: stagedPolicyId, requirements },
    archivedStages: [
      {
        id: archivedStageId,
        pipelineId,
        position: 2,
        slug: "review",
        name: "Review candidate",
        anyoneCanApprove: true,
        archivedAt: "2026-11-15T20:00:00.000Z",
      },
    ],
  },
};

function testClient({
  draft,
  rpc,
}: {
  draft?: DraftFixture;
  rpc?: (name: string, body: unknown) => Response;
} = {}) {
  const fetch = vi.fn(async (input: string | Request | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const rest = url.pathname.replace("/rest/v1/", "");
    if (rest.startsWith("rpc/") && rpc && typeof init?.body === "string") {
      return rpc(rest, JSON.parse(init.body));
    }

    expect(url.searchParams.get("workspace_id")).toBe("eq." + workspaceId);
    switch (rest) {
      case "factories":
        return Response.json([{ id: factoryId }]);
      case "factory_definition_activations":
        return Response.json([{ activation_number: 3, revision_id: revisionId }]);
      case "factory_definition_revisions":
        return Response.json(publishedFixture);
      case "factory_definition_drafts":
        expect(url.searchParams.get("base_activation_number")).toBe("eq.3");
        return Response.json(draft ? [draft] : []);
      case "pipelines":
        return Response.json([
          { id: pipelineId, is_default: true, name: "Pipeline", operating_rules_md: "" },
        ]);
      case "pipeline_stages":
        return Response.json([{ id: stageId, archived_at: null }]);
      default:
        throw new Error("Unexpected Settings request " + rest);
    }
  });
  const client = createClient<Database>("http://localhost:9999", "test-key", { global: { fetch } });
  return {
    client,
    fetchedPaths: () =>
      fetch.mock.calls.map(
        ([input]) => new URL(input instanceof Request ? input.url : input).pathname,
      ),
    factoryLookups: () =>
      fetch.mock.calls
        .map(([input]) => new URL(input instanceof Request ? input.url : input))
        .filter(({ pathname }) => pathname === "/rest/v1/factories")
        .map(({ searchParams }) => ({
          id: searchParams.get("id"),
          isDefault: searchParams.get("is_default"),
          status: searchParams.get("status"),
        })),
  };
}

describe("factory Settings snapshots", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.loadCatalog.mockResolvedValue(catalog);
    mocks.activationRequirements.mockReturnValue({
      enabledSandboxProviders: ["vercel"],
      requiredProbes: ["git"],
    });
  });

  it("shows archived candidates and changed policies only in manager views", async () => {
    const { client, fetchedPaths } = testClient({ draft: existingDraft });
    await expect(loadFactorySettings(client, workspaceId, false)).resolves.toMatchObject({
      published: { id: revisionId },
      draft: null,
      publishedStages: [{ id: stageId, name: "Prepare", slug: "prepare" }],
      pipeline: { stages: [{ id: stageId, name: "Prepare" }], archivedStages: [] },
      executionPolicy: null,
    });
    expect(fetchedPaths()).not.toContain("/rest/v1/factory_definition_drafts");

    await expect(loadFactorySettings(client, workspaceId, true)).resolves.toMatchObject({
      published: { id: revisionId },
      draft: { id: draftId },
      publishedStages: [{ id: stageId, name: "Prepare", slug: "prepare" }],
      pipeline: {
        stages: [{ id: stageId, name: "Prepare candidate" }],
        archivedStages: [{ id: archivedStageId, name: "Review candidate" }],
      },
      executionPolicy: requirements,
    });
  });

  it("reads the requested factory instead of the workspace default", async () => {
    const { client, factoryLookups } = testClient({ draft: existingDraft });
    await expect(loadFactorySettings(client, workspaceId, true, factoryId)).resolves.toMatchObject({
      published: { id: revisionId },
      draft: { id: draftId },
    });
    await loadFactorySettings(client, workspaceId, true);
    expect(factoryLookups()).toEqual([
      { id: "eq." + factoryId, isDefault: null, status: "eq.active" },
      { id: null, isDefault: "eq.true", status: "eq.active" },
    ]);
  });

  it("preserves a staged policy when another section changes and returns the accepted save", async () => {
    const { client, fetchedPaths } = testClient({
      draft: existingDraft,
      rpc: (name, body) => {
        expect(name).toBe("rpc/save_settings_factory_definition_draft");
        expect(body).toMatchObject({
          p_factory_id: factoryId,
          p_actor_user_id: actorUserId,
          p_expected_activation_number: 3,
          p_expected_draft_id: draftId,
          p_settings_metadata: { executionPolicy: { id: stagedPolicyId, requirements } },
        });
        return Response.json({ id: nextDraftId, canonical_digest: "a".repeat(64) });
      },
    });
    await expect(
      mutateFactorySettings({
        client,
        workspaceId,
        actorUserId,
        command: {
          action: "save",
          expectedActivationNumber: 3,
          expectedDraftId: draftId,
          patch: { kind: "agent", agent: { ...live.bundle.agent, maxRetries: 2 } },
        },
      }),
    ).resolves.toMatchObject({
      ok: true,
      snapshot: {
        draft: { id: nextDraftId, digest: "a".repeat(64) },
        agent: { maxRetries: 2 },
        executionPolicy: requirements,
      },
    });
    expect(fetchedPaths().at(-1)).toBe("/rest/v1/rpc/save_settings_factory_definition_draft");
  });

  it("keeps a stage runtime override when Settings edits the pipeline", async () => {
    const stageAgent = { provider: "claude-code", model: "claude-sonnet-4-6", effort: null };
    const overridden = compileFactoryDefinition(
      {
        kind: "structured",
        value: {
          ...factoryDefinitionFromBundle(staged.bundle),
          stages: [{ ...factoryDefinitionFromBundle(staged.bundle).stages[0], agent: stageAgent }],
        },
      },
      { ...catalog, executionPolicyRevisions: [{ id: stagedPolicyId, workspaceId }] },
    );
    if (!overridden.ok) throw new Error("The stage runtime fixture must compile.");
    let savedJson = "";
    const { client } = testClient({
      draft: { ...existingDraft, ...stored(overridden, draftId) },
      rpc: (_name, body) => {
        savedJson = (body as { p_definition_json: string }).p_definition_json;
        return Response.json({ id: nextDraftId, canonical_digest: "a".repeat(64) });
      },
    });
    await mutateFactorySettings({
      client,
      workspaceId,
      actorUserId,
      command: {
        action: "save",
        expectedActivationNumber: 3,
        expectedDraftId: draftId,
        patch: {
          kind: "pipeline",
          name: "Pipeline",
          operatingRulesMd: "",
          stages: [
            {
              id: stageId,
              slug: "prepare",
              name: "Prepare renamed",
              description: "",
              promptTemplateMd: "",
              anyoneCanApprove: true,
              approverMemberIds: [],
            },
          ],
        },
      },
    });
    expect(JSON.parse(savedJson).stages).toEqual([
      expect.objectContaining({ id: stageId, name: "Prepare renamed", agent: stageAgent }),
    ]);
  });

  it("keeps a stage runtime through archive and restore", async () => {
    const stageAgent = { provider: "claude-code", model: "claude-sonnet-4-6", effort: null };
    const base = factoryDefinitionFromBundle(staged.bundle);
    const overridden = compileFactoryDefinition(
      {
        kind: "structured",
        value: { ...base, stages: [{ ...base.stages[0], agent: stageAgent }] },
      },
      { ...catalog, executionPolicyRevisions: [{ id: stagedPolicyId, workspaceId }] },
    );
    if (!overridden.ok) throw new Error("The stage runtime fixture must compile.");
    const replacement = {
      slug: "replacement",
      name: "Replacement",
      description: "",
      promptTemplateMd: "",
      anyoneCanApprove: true,
      approverMemberIds: [],
    };
    const save = async (
      draft: DraftFixture,
      stages: Array<typeof replacement & { id?: string }>,
    ) => {
      let saved = { p_definition_json: "", p_settings_metadata: {} as unknown };
      const { client } = testClient({
        draft,
        rpc: (_name, body) => {
          saved = body as typeof saved;
          return Response.json({ id: nextDraftId, canonical_digest: "a".repeat(64) });
        },
      });
      await mutateFactorySettings({
        client,
        workspaceId,
        actorUserId,
        command: {
          action: "save",
          expectedActivationNumber: 3,
          expectedDraftId: draftId,
          patch: { kind: "pipeline", name: "Pipeline", operatingRulesMd: "", stages },
        },
      });
      return saved;
    };

    // Removing the stage archives it together with its runtime.
    const archived = await save({ ...existingDraft, ...stored(overridden, draftId) }, [
      replacement,
    ]);
    const archivedStages = (archived.p_settings_metadata as { archivedStages: unknown[] })
      .archivedStages;
    expect(archivedStages).toContainEqual(
      expect.objectContaining({ id: stageId, agent: stageAgent }),
    );

    // Restoring it by id brings the runtime back; a new stage gets none.
    const restored = await save(
      {
        ...existingDraft,
        definition_json: archived.p_definition_json,
        settings_metadata: archived.p_settings_metadata,
      },
      [{ ...replacement, id: stageId, slug: "prepare", name: "Prepare" }, replacement],
    );
    const [first, second] = JSON.parse(restored.p_definition_json).stages;
    expect(first).toEqual(expect.objectContaining({ id: stageId, agent: stageAgent }));
    expect(second).not.toHaveProperty("agent");
  });

  it("refuses a write when the displayed base draft has changed", async () => {
    const { client, fetchedPaths } = testClient({ draft: existingDraft });
    await expect(
      mutateFactorySettings({
        client,
        workspaceId,
        actorUserId,
        command: {
          action: "save",
          expectedActivationNumber: 3,
          expectedDraftId: null,
          patch: { kind: "execution-policy", requirements },
        },
      }),
    ).resolves.toMatchObject({ ok: false, status: 409 });
    expect(mocks.loadCatalog).not.toHaveBeenCalled();
    expect(fetchedPaths().some((path) => path.includes("/rpc/"))).toBe(false);
  });

  it("publishes only the displayed draft and returns the accepted revision even for a pending policy", async () => {
    const { client } = testClient({
      draft: existingDraft,
      rpc: (name, body) => {
        expect(name).toBe("rpc/publish_settings_factory_definition_draft");
        expect(body).toMatchObject({
          p_draft_id: draftId,
          p_expected_activation_number: 3,
          p_required_probes: ["git"],
        });
        return Response.json({ activation_number: 4, revision_id: nextRevisionId });
      },
    });
    await expect(
      mutateFactorySettings({
        client,
        workspaceId,
        actorUserId,
        command: { action: "publish", expectedActivationNumber: 3, draftId },
      }),
    ).resolves.toMatchObject({
      ok: true,
      snapshot: {
        draft: null,
        published: { id: nextRevisionId, digest: staged.canonicalDigest },
        publishedStages: [{ id: stageId, name: "Prepare candidate" }],
        activationNumber: 4,
        executionPolicy: requirements,
      },
    });
  });
});
