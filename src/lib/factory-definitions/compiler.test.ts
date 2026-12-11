import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { trustedPromptValue, untrustedPromptValue } from "@/lib/pipeline/prompt-safety";
import { renderStagePrompt } from "@/lib/prompt-templates";
import type { Database } from "@/lib/supabase/database.types";

import { compareFactoryDefinitions } from "./semantic-diff";
import {
  compileFactoryDefinition,
  factoryComponentRevisionsForBundle,
  factoryComponentRevisionsForSource,
} from "./compiler";
import type { FactoryDefinitionCatalog } from "./references";
import { compiledFactoryDefinitionSchema, type SerialFactoryDefinitionInput } from "./schema";
import { factoryWritableRepositoryIds } from "./repository-bindings";
import { loadQualifiedModelRoutingConfigurations } from "./routing-catalog";
import {
  factoryDefinitionFromBundle,
  readVerifiedFactoryDefinition,
  recompileStoredFactoryDefinition,
} from "./stored-definition";
import { projectSerialWorkflow } from "./workflow-compiler";

const workspaceId = "c5410000-0000-4000-8000-000000000001";
const otherWorkspaceId = "c5410000-0000-4000-8000-000000000002";
const pipelineId = "c5410000-0000-4000-8000-000000000003";
const repositoryId = "c5410000-0000-4000-8000-000000000004";
const otherRepositoryId = "c5410000-0000-4000-8000-000000000005";
const executionPolicyId = "c5410000-0000-4000-8000-000000000006";
const deliveryPolicyId = "c5410000-0000-4000-8000-000000000007";
const firstStageId = "c5410000-0000-4000-8000-000000000008";
const lastStageId = "c5410000-0000-4000-8000-000000000009";
const approverId = "c5410000-0000-4000-8000-000000000010";
const otherApproverId = "c5410000-0000-4000-8000-000000000011";
const agentId = "c5410000-0000-4000-8000-000000000012";
const promptRevisionId = "c5410000-0000-4000-8000-000000000013";
const docsRepositoryId = "c5410000-0000-4000-8000-000000000014";
const grantId = "c5410000-0000-4000-8000-000000000020";
const servicePrincipalId = "c5410000-0000-4000-8000-000000000021";
const docsMcpRevisionId = "ca410000-0000-4000-8000-000000000022";
const buildMcpRevisionId = "c5410000-0000-4000-8000-000000000023";
const docsMcpServerId = "c5410000-0000-4000-8000-000000000024";
const buildMcpServerId = "c5410000-0000-4000-8000-000000000025";
const mcpBindingId = "ba410000-0000-4000-8000-000000000026";
const factoryId = "c5410000-0000-4000-8000-000000000027";
const otherFactoryId = "c5410000-0000-4000-8000-000000000028";
const scorerRevisionId = "c5410000-0000-4000-8000-000000000029";
const laterScorerRevisionId = "c5410000-0000-4000-8000-000000000030";
const sourceRevisionId = "c5410000-0000-4000-8000-000000000031";
const experimentId = "c5410000-0000-4000-8000-000000000032";
const qualificationId = "c5410000-0000-4000-8000-000000000033";
const fallbackQualificationId = "c5410000-0000-4000-8000-000000000034";
const taskClassId = "c5410000-0000-4000-8000-000000000035";
const ruleId = "c5410000-0000-4000-8000-000000000036";

const catalog: FactoryDefinitionCatalog = {
  workspaceId,
  pipelines: [{ id: pipelineId, workspaceId, aliases: ["Delivery pipeline"] }],
  repositories: [{ id: repositoryId, workspaceId, aliases: ["wallie/demo"] }],
  executionPolicyRevisions: [{ id: executionPolicyId, workspaceId, aliases: ["Spend guard"] }],
  deliveryPolicyRevisions: [
    { id: deliveryPolicyId, workspaceId, pipelineId, aliases: ["PR policy"] },
  ],
  skills: [
    { id: "review@1", workspaceId, aliases: ["Review"] },
    { id: "proof@2", workspaceId, aliases: ["Proof"], sandboxProviders: ["vercel"] },
  ],
  tools: [],
  approvers: [
    { id: approverId, workspaceId },
    { id: otherApproverId, workspaceId },
  ],
  sandboxProviders: ["vercel"],
};

function candidate(): SerialFactoryDefinitionInput {
  return {
    schemaVersion: 1,
    kind: "serial",
    pipeline: "Delivery pipeline",
    repository: "wallie/demo",
    sandboxProvider: "vercel",
    agent: {
      provider: "claude_code",
      model: "claude-sonnet-4-6",
      effort: "high",
      concurrencyLimit: 2,
      stallTimeoutMs: 90_000,
      maxRetries: 1,
      maxTurns: 12,
    },
    operatingRulesMd: "{{#if artifact.previousStages.discover-risk}}Check the evidence.{{/if}}",
    executionPolicy: "Spend guard",
    deliveryPolicy: "PR policy",
    skills: ["Review", "Proof"],
    tools: [],
    stages: [
      {
        id: firstStageId,
        slug: "discover-risk",
        name: "Découvrir les risques",
        anyoneCanApprove: true,
        promptTemplateMd: "Inspect {{session.prompt}}.",
      },
      {
        id: lastStageId,
        slug: "prepare-release",
        name: "Prepare the release",
        approverMemberIds: [otherApproverId, approverId],
        promptTemplateMd: "Use {{artifact.previousStages.discover-risk}} to prepare the release.",
      },
    ],
  };
}

function compile(value: unknown, references: FactoryDefinitionCatalog = catalog) {
  return compileFactoryDefinition({ kind: "structured", value }, references);
}

function mcpFixture() {
  const input = {
    ...candidate(),
    implementationAgent: promptRevisionId,
    executionGrant: { id: grantId, version: 3 },
    mcpBindings: [
      { toolRevisionId: buildMcpRevisionId, operations: ["list"] },
      {
        toolRevisionId: docsMcpRevisionId.toUpperCase(),
        operations: ["search", "Read"],
        secretBindingId: mcpBindingId.toUpperCase(),
      },
    ],
  };
  const references: FactoryDefinitionCatalog = {
    ...catalog,
    agentPromptRevisions: [
      {
        id: promptRevisionId,
        workspaceId,
        agentId,
        promptRevisionId,
        promptMd: "",
        promptSha256: createHash("sha256").update("").digest("hex"),
      },
    ],
    tools: [
      {
        id: docsMcpRevisionId,
        workspaceId,
        serverId: docsMcpServerId,
        serverSlug: "reference-docs",
        endpoint: "https://docs.example.test/mcp",
        revisionNumber: 2,
        authKind: "bearer",
        operations: ["Read", "archive", "search"],
      },
      {
        id: buildMcpRevisionId,
        workspaceId,
        serverId: buildMcpServerId,
        serverSlug: "build-catalog",
        endpoint: "https://builds.example.test/mcp",
        revisionNumber: 1,
        authKind: "none",
        operations: ["list"],
      },
    ],
    mcpSecretBindings: [
      {
        id: mcpBindingId,
        workspaceId,
        grantId,
        agentId,
        servicePrincipalId,
        toolRevisionId: docsMcpRevisionId,
      },
    ],
    mcpExecutionGrant: {
      id: grantId,
      workspaceId,
      servicePrincipalId,
      version: 3,
      toolIds: [
        `${docsMcpRevisionId}/Read`,
        `${docsMcpRevisionId}/search`,
        `${buildMcpRevisionId}/list`,
      ],
    },
  };
  return { input, references };
}

describe("factory model routing", () => {
  const configuration = {
    agentId,
    definitionRevisionId: sourceRevisionId,
    experimentId,
    qualificationId,
    scorerRevisionId,
    harness: "codex",
    modelKey: "openai/gpt-5.4-2026-03-05",
    workerRuntime: "node",
  } as const;
  const fallback = {
    ...configuration,
    qualificationId: fallbackQualificationId,
    modelKey: "openai/gpt-5.4-mini-2026-03-17",
  };
  const policy = {
    version: 1,
    taskClasses: [{ id: taskClassId, slug: "bug-fix", name: "Bug fix" }],
    rules: [
      {
        id: ruleId,
        taskClassId,
        configuration,
        constraints: {
          qualityFloorBps: 8_000,
          maxMeanCostUsd: null,
          maxLatencyMs: 60_000,
          minResolvedTrials: 10,
          minConfidenceBps: 9_000,
        },
        onUnavailable: { kind: "fallback", configuration: fallback },
      },
    ],
    onUnmatched: { kind: "escalate" },
  };
  const scope = { workspaceId, factoryId };
  const qualified = [configuration, fallback].map((target) => ({ ...target, ...scope }));
  const references = { ...catalog, factoryId, modelRoutingConfigurations: qualified };

  it("round-trips routing through the factory digest and retains bytes after another edit", () => {
    const value = { ...candidate(), modelRouting: policy };
    const original = compile(value, references);
    expect(original.ok).toBe(true);
    if (!original.ok) return;

    expect(original.bundle.modelRouting).toEqual(policy);
    for (const selection of [
      factoryComponentRevisionsForSource({ kind: "structured", value }),
      factoryComponentRevisionsForBundle(original.bundle),
    ]) {
      expect(selection).toHaveProperty("modelRoutingConfigurations", [configuration, fallback]);
    }
    expect(
      recompileStoredFactoryDefinition(
        original.definitionJson,
        original.canonicalDigest,
        references,
      ),
    ).toEqual(original);
    const edited = compile(
      {
        ...factoryDefinitionFromBundle(original.bundle),
        modelRouting: { ...policy, taskClasses: [{ ...policy.taskClasses[0], name: "Fix" }] },
      },
      references,
    );
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.canonicalDigest).not.toBe(original.canonicalDigest);
    expect(JSON.parse(original.definitionJson).modelRouting).toEqual(policy);
    expect(edited.bundle.agent).toEqual(original.bundle.agent);
    expect(compareFactoryDefinitions(original.bundle, edited.bundle)).toMatchObject({
      fields: [{ label: "Model routing policy", multiline: true }],
      stages: [],
    });
  });

  it("compiles a per-stage (version 2) policy whose classes name the definition's stages", () => {
    const stagePolicy = {
      ...policy,
      version: 2,
      taskClasses: [{ id: taskClassId, slug: "prepare-release", name: "Prepare release" }],
    };
    const compiled = compile({ ...candidate(), modelRouting: stagePolicy }, references);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.bundle.modelRouting).toEqual(stagePolicy);
    expect(JSON.parse(compiled.definitionJson).modelRouting.version).toBe(2);
  });

  it("rejects a version 2 class that matches no stage and names the stage slugs", () => {
    const stagePolicy = { ...policy, version: 2 };
    expect(compile({ ...candidate(), modelRouting: stagePolicy }, references)).toEqual({
      ok: false,
      diagnostics: [
        {
          path: ["modelRouting", "taskClasses", 0, "slug"],
          code: "invalid_schema",
          message:
            'Per-stage routing matches a task class to the stage with the same slug, and no stage uses "bug-fix". Use one of this definition\'s stage slugs: "discover-risk", "prepare-release".',
        },
      ],
    });
  });

  it("rejects a version 2 policy whose unmatched stages fall back", () => {
    const stagePolicy = {
      ...policy,
      version: 2,
      taskClasses: [{ id: taskClassId, slug: "discover-risk", name: "Discover risk" }],
      onUnmatched: {
        kind: "fallback",
        configuration: fallback,
        constraints: policy.rules[0].constraints,
      },
    };
    expect(compile({ ...candidate(), modelRouting: stagePolicy }, references)).toMatchObject({
      ok: false,
      diagnostics: [
        expect.objectContaining({
          path: ["modelRouting", "onUnmatched", "kind"],
          code: "invalid_schema",
        }),
      ],
    });
  });

  it("keeps version 1 classes independent of stage slugs", () => {
    // "bug-fix" names no stage; version 1 routes by the first stage's slug at admission.
    expect(compile({ ...candidate(), modelRouting: policy }, references)).toMatchObject({
      ok: true,
    });
  });

  it("rejects missing, cross-factory, mismatched, and ambiguous qualification records", () => {
    const value = { ...candidate(), modelRouting: policy };
    const badConfigurations = [
      [],
      [qualified[0], { ...qualified[1], factoryId: otherFactoryId }],
      [qualified[0], { ...qualified[1], workerRuntime: "workerd" as const }],
    ];
    for (const modelRoutingConfigurations of badConfigurations) {
      expect(compile(value, { ...references, modelRoutingConfigurations })).toMatchObject({
        ok: false,
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            path: ["modelRouting", "rules", 0, "onUnavailable", "configuration"],
            code: "missing_reference",
          }),
        ]),
      });
    }
    expect(
      compile(value, { ...references, modelRoutingConfigurations: [...qualified, qualified[0]] }),
    ).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ code: "ambiguous_reference" })],
    });
  });

  it("batch-resolves exact frozen candidate receipts against their definition bytes and agent", async () => {
    const fixture = mcpFixture();
    const source = compile(fixture.input, fixture.references);
    expect(source.ok).toBe(true);
    if (!source.ok) return;

    const queries: URL[] = [];
    const fetch: typeof globalThis.fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      queries.push(url);
      expect(url.searchParams.get("workspace_id")).toBe(`eq.${workspaceId}`);
      expect(url.searchParams.get("factory_id")).toBe(`eq.${factoryId}`);
      if (url.pathname.endsWith("/factory_definition_revisions")) {
        expect(url.searchParams.get("id")).toBe(`in.(${sourceRevisionId})`);
        return Response.json([
          {
            id: sourceRevisionId,
            canonical_digest: source.canonicalDigest,
            definition_json: source.definitionJson,
          },
        ]);
      }
      if (url.pathname.endsWith("/factory_benchmark_evaluation_dimensions")) {
        expect(url.searchParams.get("or")).toBe(
          `(and(experiment_id.eq.${experimentId},scorer_revision_id.eq.${scorerRevisionId}),and(experiment_id.eq.${experimentId},scorer_revision_id.eq.${laterScorerRevisionId}))`,
        );
        return Response.json([
          { experiment_id: experimentId, scorer_revision_id: scorerRevisionId },
        ]);
      }
      expect(url.pathname.endsWith("/factory_benchmark_experiment_candidates")).toBe(true);
      const filters = [configuration, fallback].map(
        (target) =>
          `and(experiment_id.eq.${experimentId},definition_revision_id.eq.${sourceRevisionId},qualification_id.eq.${target.qualificationId},worker_runtime.eq.node)`,
      );
      expect(url.searchParams.get("or")).toBe(`(${filters.join(",")})`);
      return Response.json(
        [configuration, fallback].map((target) => ({
          experiment_id: experimentId,
          definition_revision_id: sourceRevisionId,
          definition_digest: source.canonicalDigest,
          qualification_id: target.qualificationId,
          canonical_model_key: target.modelKey,
          harness: target.harness,
          worker_runtime: target.workerRuntime,
        })),
      );
    };
    const client = createClient<Database>("http://factory.test", "test-service-key", {
      auth: { persistSession: false },
      global: { fetch },
    });
    await expect(
      loadQualifiedModelRoutingConfigurations(client, scope, [
        configuration,
        configuration,
        fallback,
        { ...configuration, agentId: otherFactoryId },
        { ...configuration, modelKey: "openai/gpt-incompatible" },
        { ...configuration, scorerRevisionId: laterScorerRevisionId },
      ]),
    ).resolves.toEqual(qualified);
    expect(queries).toHaveLength(3);
  });
});

describe("compileFactoryDefinition", () => {
  it("projects seeded plan/build approval order from a verified version 1 bundle", () => {
    const source = candidate();
    const compiled = compile({
      ...source,
      operatingRulesMd: "",
      stages: [
        { ...source.stages[0], slug: "plan", name: "Plan" },
        {
          id: lastStageId,
          slug: "build",
          name: "Build",
          approverMemberIds: [approverId],
          promptTemplateMd: "Use {{artifact.previousStages.plan}}.",
        },
      ],
    });
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    const verified = readVerifiedFactoryDefinition(
      compiled.definitionJson,
      compiled.canonicalDigest,
    );
    if (!verified) throw new Error("Cannot read the stored serial revision.");

    const workflow = projectSerialWorkflow(verified);
    const plan = `stage.${firstStageId}`;
    const planApproval = `approval.${firstStageId}`;
    const build = `stage.${lastStageId}`;
    const buildApproval = `approval.${lastStageId}`;
    expect(workflow.entryNodeId).toBe(plan);
    expect(workflow.nodes).toMatchObject([
      { id: plan, kind: "agent", stage: { slug: "plan", previousStageIds: [] } },
      {
        id: planApproval,
        kind: "human-gate",
        approval: { anyoneCanApprove: true, approverMemberIds: [] },
      },
      { id: build, kind: "agent", stage: { slug: "build", previousStageIds: [firstStageId] } },
      {
        id: buildApproval,
        kind: "human-gate",
        approval: { anyoneCanApprove: false, approverMemberIds: [approverId] },
      },
    ]);
    expect(workflow.edges.map(({ from, to }) => [from, to])).toEqual([
      [plan, planApproval],
      [planApproval, build],
      [build, buildApproval],
    ]);
    expect(
      recompileStoredFactoryDefinition(compiled.definitionJson, compiled.canonicalDigest, catalog),
    ).toEqual(compiled);
  });

  it("projects custom version 2 stages without inferring omitted stages or approvals", () => {
    const source = candidate();
    const compiled = compile({
      ...source,
      schemaVersion: 2,
      scorerRevisionIds: [],
      operatingRulesMd: "",
      stages: [{ ...source.stages[0], anyoneCanApprove: false }],
    });
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    const verified = readVerifiedFactoryDefinition(
      compiled.definitionJson,
      compiled.canonicalDigest,
    );
    if (!verified) throw new Error("Cannot read the stored serial revision.");

    expect(projectSerialWorkflow(verified)).toMatchObject({
      entryNodeId: `stage.${firstStageId}`,
      nodes: [
        {
          kind: "agent",
          stage: {
            id: firstStageId,
            slug: "discover-risk",
            promptTemplateMd: "Inspect {{session.prompt}}.",
            previousStageIds: [],
          },
        },
        {
          kind: "human-gate",
          stageId: firstStageId,
          approval: { anyoneCanApprove: false, approverMemberIds: [] },
        },
      ],
      edges: [{ from: `stage.${firstStageId}`, to: `approval.${firstStageId}` }],
    });
  });

  it("compiles an empty MCP tool list without serializing an empty manifest", () => {
    const original = compile(candidate());
    expect(original.ok).toBe(true);
    if (!original.ok) return;
    expect(compile({ ...candidate(), mcpBindings: [] })).toEqual(original);
    expect(original.bundle).not.toHaveProperty("mcpManifest");
    expect(original.bundle.toolIds).toEqual([]);
    expect(
      compiledFactoryDefinitionSchema.safeParse({ ...original.bundle, toolIds: ["unbound"] })
        .success,
    ).toBe(false);
  });

  it("pins the exact reviewed operations and opaque MCP secret reference in canonical order", () => {
    const { input, references } = mcpFixture();
    const compiled = compile(input, references);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.bundle.mcpManifest).toEqual({
      agentId,
      servers: [
        {
          toolRevisionId: buildMcpRevisionId,
          serverId: buildMcpServerId,
          serverSlug: "build-catalog",
          revisionNumber: 1,
          endpoint: "https://builds.example.test/mcp",
          operations: ["list"],
          auth: { kind: "none" },
        },
        {
          toolRevisionId: docsMcpRevisionId,
          serverId: docsMcpServerId,
          serverSlug: "reference-docs",
          revisionNumber: 2,
          endpoint: "https://docs.example.test/mcp",
          operations: ["Read", "search"],
          auth: { kind: "bearer", secretBindingId: mcpBindingId },
        },
      ],
    });
    const reviewedToolIds = [
      `${buildMcpRevisionId}/list`,
      `${docsMcpRevisionId}/Read`,
      `${docsMcpRevisionId}/search`,
    ];
    expect(compiled.bundle.toolIds).toEqual(reviewedToolIds);
    expect(
      compiledFactoryDefinitionSchema.safeParse({ ...compiled.bundle, toolIds: [] }).success,
    ).toBe(false);
    expect(compiled.definitionJson).not.toContain("workspace_secret_id");
    const mcpSelection = {
      mcpToolRevisionIds: [buildMcpRevisionId, docsMcpRevisionId],
      mcpSecretBindingIds: [mcpBindingId],
      mcpExecutionGrantId: grantId,
    };
    expect(factoryComponentRevisionsForBundle(compiled.bundle)).toMatchObject(mcpSelection);
    expect(factoryComponentRevisionsForSource({ kind: "structured", value: input })).toMatchObject(
      mcpSelection,
    );
    expect(compile(factoryDefinitionFromBundle(compiled.bundle), references)).toEqual(compiled);
    expect(
      recompileStoredFactoryDefinition(
        compiled.definitionJson,
        compiled.canonicalDigest,
        references,
      ),
    ).toEqual(compiled);
    expect(compile({ ...input, mcpBindings: input.mcpBindings.toReversed() }, references)).toEqual(
      compiled,
    );
    expect(
      recompileStoredFactoryDefinition(compiled.definitionJson, compiled.canonicalDigest, {
        ...references,
        tools: references.tools.filter(({ id }) => id !== docsMcpRevisionId),
      }),
    ).toMatchObject({ ok: false });
    expect(
      recompileStoredFactoryDefinition(compiled.definitionJson, compiled.canonicalDigest, {
        ...references,
        tools: references.tools.map((revision) =>
          revision.id === docsMcpRevisionId
            ? { ...revision, endpoint: "https://elsewhere.example.test/mcp" }
            : revision,
        ),
      }),
    ).toMatchObject({ ok: false });
  });

  it("rejects operations outside the grant and rejects a stale grant version", () => {
    const { input, references } = mcpFixture();
    expect(
      compile({ ...input, executionGrant: { id: grantId, version: 2 } }, references),
    ).toMatchObject({ ok: false, diagnostics: [{ path: ["executionGrant"] }] });
    expect(
      compile(
        {
          ...input,
          mcpBindings: [{ ...input.mcpBindings[1], operations: ["archive"] }],
        },
        references,
      ),
    ).toMatchObject({
      ok: false,
      diagnostics: [{ path: ["mcpBindings", 0, "operations"] }],
    });
    expect(
      compile({ ...input, mcpBindings: [...input.mcpBindings, input.mcpBindings[0]] }, references),
    ).toMatchObject({
      ok: false,
      diagnostics: [{ path: ["mcpBindings", 2, "toolRevisionId"] }],
    });
  });

  it("checks the exact secret purpose and rejects raw per-tool credentials", () => {
    const { input, references } = mcpFixture();
    const foreignBinding = {
      id: mcpBindingId,
      workspaceId,
      grantId,
      servicePrincipalId,
      agentId,
      toolRevisionId: buildMcpRevisionId,
    };
    expect(compile(input, { ...references, mcpSecretBindings: [foreignBinding] })).toMatchObject({
      ok: false,
      diagnostics: [{ path: ["mcpBindings", 1, "secretBindingId"] }],
    });
    expect(
      compile(
        {
          ...input,
          credentialBindingId: mcpBindingId,
          mcpBindings: [{ ...input.mcpBindings[1], secretBindingId: undefined }],
        },
        references,
      ),
    ).toMatchObject({
      ok: false,
      diagnostics: [{ path: ["mcpBindings", 0, "secretBindingId"] }],
    });
    expect(
      compile(
        {
          ...input,
          mcpBindings: [{ ...input.mcpBindings[1], token: "synthetic-secret" }],
        },
        references,
      ),
    ).toMatchObject({ ok: false });
  });

  it("pins the exact execution grant and preserves it when reopening a saved definition", () => {
    const id = "c5410000-0000-4000-8000-000000000015";
    const result = compile({
      ...candidate(),
      executionGrant: { id: id.toUpperCase(), version: 2 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.bundle.executionGrant).toEqual({ id, version: 2 });
    expect(factoryDefinitionFromBundle(result.bundle).executionGrant).toEqual({ id, version: 2 });
    expect(
      recompileStoredFactoryDefinition(result.definitionJson, result.canonicalDigest, catalog),
    ).toEqual(result);
  });

  it("pins ordered exact context documents without adding a whole repository snapshot", () => {
    const contextDocuments = [
      { sourceId: "aa410000-0000-4000-8000-000000000027", revisionId: docsMcpRevisionId },
      { sourceId: "ba410000-0000-4000-8000-000000000028", revisionId: buildMcpRevisionId },
    ];
    const source = { ...candidate(), executionGrant: { id: grantId, version: 3 } };
    const original = compile(source);
    const selected = compile({
      ...source,
      contextDocuments: contextDocuments.map(({ sourceId, revisionId }) => ({
        sourceId: sourceId.toUpperCase(),
        revisionId: revisionId.toUpperCase(),
      })),
    });
    const reversed = compile({ ...source, contextDocuments: contextDocuments.toReversed() });
    if (!original.ok || !selected.ok || !reversed.ok)
      throw new Error("Expected compiled definitions.");

    expect(selected.bundle.contextDocuments).toEqual(contextDocuments);
    expect(selected.bundle.readContextRepositoryIds).toBeUndefined();
    expect(selected.canonicalDigest).not.toBe(reversed.canonicalDigest);
    expect(factoryDefinitionFromBundle(selected.bundle).contextDocuments).toEqual(contextDocuments);
    expect(
      recompileStoredFactoryDefinition(selected.definitionJson, selected.canonicalDigest, catalog),
    ).toMatchObject({ ok: true, canonicalDigest: selected.canonicalDigest });
    expect(compareFactoryDefinitions(original.bundle, selected.bundle).fields).toEqual([
      expect.objectContaining({
        label: "External context documents",
        before: [],
        after: [
          contextDocuments[0].sourceId + " · " + contextDocuments[0].revisionId,
          contextDocuments[1].sourceId + " · " + contextDocuments[1].revisionId,
        ],
      }),
    ]);
    expect(compile({ ...candidate(), contextDocuments })).toMatchObject({
      ok: false,
      diagnostics: [{ path: ["contextDocuments"] }],
    });
    expect(
      compile({ ...source, contextDocuments: [contextDocuments[0], contextDocuments[0]] }),
    ).toMatchObject({ ok: false, diagnostics: [{ path: ["contextDocuments"] }] });
  });

  it.each([
    { executionPolicy: null },
    { writableRepositories: ["wallie/demo"] },
    { executionGrant: { id: repositoryId, version: 0 } },
  ])("requires a versioned grant pin, an exact writer, and a budget revision (%j)", (overrides) => {
    expect(
      compile({
        ...candidate(),
        executionGrant: { id: repositoryId, version: 1 },
        ...overrides,
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ path: expect.arrayContaining(["executionGrant"]) }),
      ]),
    });
  });

  it("pins the default, alternate writable and read-context repository identities", () => {
    const references = {
      ...catalog,
      repositories: [
        ...catalog.repositories,
        { id: otherRepositoryId, workspaceId, aliases: ["wallie/runtime"] },
        { id: docsRepositoryId, workspaceId, aliases: ["wallie/docs"] },
      ],
    };
    const result = compile(
      {
        ...candidate(),
        writableRepositories: ["wallie/runtime"],
        readContextRepositories: ["wallie/docs"],
      },
      references,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(factoryWritableRepositoryIds(result.bundle)).toEqual([repositoryId, otherRepositoryId]);
    expect(result.bundle.readContextRepositoryIds).toEqual([docsRepositoryId]);
    expect(
      recompileStoredFactoryDefinition(result.definitionJson, result.canonicalDigest, references),
    ).toEqual(result);
    expect(
      compiledFactoryDefinitionSchema.safeParse({
        ...result.bundle,
        readContextRepositoryIds: [otherRepositoryId],
      }).success,
    ).toBe(false);
    expect(
      compile({ ...candidate(), writableRepositories: [], readContextRepositories: [] }),
    ).toEqual(compile(candidate()));
  });

  it("rejects cross-purpose duplicates and references outside the eligible catalog", () => {
    const references = {
      ...catalog,
      repositories: [
        ...catalog.repositories,
        { id: otherRepositoryId, workspaceId: otherWorkspaceId },
      ],
    };
    expect(
      compile(
        {
          ...candidate(),
          writableRepositories: ["wallie/demo"],
          readContextRepositories: [repositoryId, otherRepositoryId],
        },
        references,
      ),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        { path: ["writableRepositories", 0], code: "duplicate_repository_binding" },
        { path: ["readContextRepositories", 0], code: "duplicate_repository_binding" },
        { path: ["readContextRepositories", 1], code: "missing_reference" },
      ],
    });
  });

  it("reads selected prompt and skill revisions only from valid structured or JSON sources", () => {
    const value = { ...candidate(), implementationAgent: promptRevisionId.toUpperCase() };
    const revisions = {
      agentPromptRevisionId: promptRevisionId,
      skillRevisionIds: value.skills,
    };
    expect(factoryComponentRevisionsForSource({ kind: "structured", value })).toEqual(revisions);
    expect(
      factoryComponentRevisionsForSource({ kind: "json", text: JSON.stringify(value) }),
    ).toEqual(revisions);
    expect(factoryComponentRevisionsForSource({ kind: "structured", value: candidate() })).toEqual({
      skillRevisionIds: value.skills,
    });
    expect(
      factoryComponentRevisionsForSource({
        kind: "structured",
        value: { ...value, implementationAgent: "invalid-uuid" },
      }),
    ).toEqual({});
    expect(factoryComponentRevisionsForSource({ kind: "json", text: "{" })).toEqual({});
    expect(
      factoryComponentRevisionsForSource({
        kind: "json",
        text: '{"implementationAgent":"one","implementationAgent":"two"}',
      }),
    ).toEqual({});
  });

  it("does not compile a skill binding that the current catalog does not offer", () => {
    const revisionId = "81b90000-0000-4000-8000-000000000035";
    const source = { ...candidate(), skills: [revisionId] };
    const available = { ...catalog, skills: [{ id: revisionId, workspaceId }] };
    const initial = compile(source, available);
    expect(initial).toMatchObject({ ok: true, bundle: { skillIds: [revisionId] } });
    expect(compile(source, { ...catalog, skills: [] })).toMatchObject({
      ok: false,
      diagnostics: [{ path: ["skills", 0], code: "missing_reference" }],
    });
  });

  it("pins named-agent prompt bytes and keeps template-looking instructions literal", () => {
    const promptMd =
      "Use {{session.prompt}} and {{artifact.previousStages.future-stage}} literally.";
    const prompt = {
      id: promptRevisionId,
      workspaceId,
      agentId,
      promptRevisionId,
      promptMd,
      promptSha256: createHash("sha256").update(promptMd, "utf8").digest("hex"),
    };
    const references = { ...catalog, agentPromptRevisions: [prompt] };
    const compiled = compile({ ...candidate(), implementationAgent: promptRevisionId }, references);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.bundle.implementationAgent).toEqual({
      agentId,
      promptRevisionId,
      promptMd,
      promptSha256: prompt.promptSha256,
    });
    expect(factoryDefinitionFromBundle(compiled.bundle).implementationAgent).toBe(promptRevisionId);
    const updatedCatalog = {
      ...references,
      agentPromptRevisions: [
        prompt,
        {
          ...prompt,
          id: otherRepositoryId,
          promptRevisionId: otherRepositoryId,
          promptMd: "New candidate",
        },
      ],
    };
    expect(
      recompileStoredFactoryDefinition(
        compiled.definitionJson,
        compiled.canonicalDigest,
        updatedCatalog,
      ),
    ).toEqual(compiled);
  });

  it("keeps only the opaque service binding reference in the canonical definition", () => {
    const bindingId = "c5410000-0000-4000-8000-000000000018";
    const promptMd = "Review the workspace task.";
    const references = {
      ...catalog,
      agentPromptRevisions: [
        {
          id: promptRevisionId,
          workspaceId,
          agentId,
          promptRevisionId,
          promptMd,
          promptSha256: createHash("sha256").update(promptMd, "utf8").digest("hex"),
        },
      ],
    };
    const source = {
      ...candidate(),
      implementationAgent: promptRevisionId,
      executionGrant: { id: agentId, version: 1 },
      credentialBindingId: bindingId.toUpperCase(),
    };
    const compiled = compile(source, references);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.bundle.credentialBindingId).toBe(bindingId);
    expect(factoryDefinitionFromBundle(compiled.bundle).credentialBindingId).toBe(bindingId);
    expect(
      recompileStoredFactoryDefinition(
        compiled.definitionJson,
        compiled.canonicalDigest,
        references,
      ),
    ).toEqual(compiled);
    expect(compile({ ...source, credentialValue: "synthetic-secret" }, references)).toMatchObject({
      ok: false,
    });
    expect(compile({ ...source, implementationAgent: undefined }, references)).toMatchObject({
      ok: false,
    });
    expect(compile({ ...source, executionGrant: undefined }, references)).toMatchObject({
      ok: false,
    });
  });

  it("rejects missing or foreign agent prompts and caller-supplied prompt authority", () => {
    const promptMd = "Trusted instructions";
    const foreign = {
      id: promptRevisionId,
      workspaceId: otherWorkspaceId,
      agentId,
      promptRevisionId,
      promptMd,
      promptSha256: createHash("sha256").update(promptMd, "utf8").digest("hex"),
    };
    expect(
      compile(
        { ...candidate(), implementationAgent: promptRevisionId },
        {
          ...catalog,
          agentPromptRevisions: [foreign],
        },
      ),
    ).toMatchObject({
      ok: false,
      diagnostics: [{ path: ["implementationAgent"], code: "missing_reference" }],
    });
    expect(
      compile({ ...candidate(), implementationAgent: { ...foreign, authority: "owner" } }),
    ).toMatchObject({ ok: false });
    const original = compile(candidate());
    expect(original.ok).toBe(true);
    if (!original.ok) return;
    expect(original.definitionJson).not.toContain("implementationAgent");
    expect(
      recompileStoredFactoryDefinition(original.definitionJson, original.canonicalDigest, {
        ...catalog,
        agentPromptRevisions: [],
      }),
    ).toEqual(original);
  });

  it("compiles structured and JSON inputs into the same stable IDs, canonical bytes, and digest", () => {
    const input = candidate();
    input.agent.maxRetries = -0;
    const byId = {
      ...input,
      repository: repositoryId.toUpperCase(),
      pipeline: pipelineId,
      executionPolicy: executionPolicyId,
      deliveryPolicy: deliveryPolicyId,
      agent: { ...input.agent, provider: "claude-code" },
      skills: ["proof@2", "review@1", "Review"],
      stages: input.stages.map(({ id, approverMemberIds, ...stage }) => ({
        ...stage,
        id: id.toUpperCase(),
        approverMemberIds: approverMemberIds?.toReversed(),
      })),
    };
    const result = compile(input);
    const fromFile = compileFactoryDefinition(
      { kind: "json", text: JSON.stringify(byId, null, 2) },
      catalog,
    );
    expect(result.ok).toBe(true);
    expect(fromFile).toEqual(result);
    if (!result.ok) return;
    expect(result.bundle).toMatchObject({
      schemaVersion: 1,
      kind: "serial",
      pipelineId,
      repositoryId,
      executionPolicyRevisionId: executionPolicyId,
      deliveryPolicyRevisionId: deliveryPolicyId,
      skillIds: ["proof@2", "review@1"],
      toolIds: [],
      operatingRuleStageIds: [firstStageId],
      stages: [
        { id: firstStageId, name: "Découvrir les risques", previousStageIds: [] },
        {
          id: lastStageId,
          approverMemberIds: [approverId, otherApproverId],
          previousStageIds: [firstStageId],
        },
      ],
    });
    expect(JSON.parse(result.definitionJson)).toEqual(result.bundle);
    expect(result.canonicalDigest).toBe(
      createHash("sha256").update(result.definitionJson, "utf8").digest("hex"),
    );
  });

  it("compiles without a turn cap and keeps a stored legacy cap byte-stable", () => {
    const { maxTurns, ...agent } = candidate().agent;
    expect(maxTurns).toBe(12);
    const uncapped = compile({ ...candidate(), agent });
    expect(uncapped.ok).toBe(true);
    if (!uncapped.ok) return;
    expect(uncapped.bundle.agent).not.toHaveProperty("maxTurns");
    expect(
      recompileStoredFactoryDefinition(uncapped.definitionJson, uncapped.canonicalDigest, catalog),
    ).toEqual(uncapped);

    // Revisions written before the cap was removed must keep their digest.
    const legacy = compile(candidate());
    expect(legacy.ok).toBe(true);
    if (!legacy.ok) return;
    expect(legacy.bundle.agent.maxTurns).toBe(12);
    expect(legacy.canonicalDigest).not.toBe(uncapped.canonicalDigest);
    expect(
      recompileStoredFactoryDefinition(legacy.definitionJson, legacy.canonicalDigest, catalog),
    ).toEqual(legacy);
  });

  it("preserves custom stage order as part of definition identity", () => {
    const input = candidate();
    const stages = input.stages.map((stage) => ({
      ...stage,
      promptTemplateMd: "Keep exact line endings.\n",
    }));
    const a = compile({ ...input, stages });
    const b = compile({ ...input, stages: stages.toReversed() });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(b.bundle.stages.map((stage) => stage.id)).toEqual([lastStageId, firstStageId]);
    expect(a.canonicalDigest).not.toBe(b.canonicalDigest);
  });

  it("pins version 2 scorer revisions in canonical order and round-trips stored bytes", () => {
    const revisions = [scorerRevisionId, laterScorerRevisionId];
    const references = {
      ...catalog,
      factoryId,
      scorerRevisions: revisions.map((id) => ({ id, workspaceId, factoryId })),
    };
    const source = {
      ...candidate(),
      schemaVersion: 2,
      scorerRevisionIds: [laterScorerRevisionId, scorerRevisionId.toUpperCase()],
    };
    const compiled = compile(source, references);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.bundle).toMatchObject({ schemaVersion: 2, scorerRevisionIds: revisions });
    expect(compile({ ...source, scorerRevisionIds: revisions }, references)).toEqual(compiled);
    expect(factoryComponentRevisionsForSource({ kind: "structured", value: source })).toMatchObject(
      { scorerRevisionIds: revisions.toReversed() },
    );
    expect(factoryComponentRevisionsForBundle(compiled.bundle)).toMatchObject({
      scorerRevisionIds: revisions,
    });
    expect(
      recompileStoredFactoryDefinition(
        compiled.definitionJson,
        compiled.canonicalDigest,
        references,
      ),
    ).toEqual(compiled);
    expect(
      compiledFactoryDefinitionSchema.safeParse({
        ...compiled.bundle,
        scorerRevisionIds: revisions.toReversed(),
      }).success,
    ).toBe(false);
  });

  it("checks the scorer revision shape and schema version before resolving anything", () => {
    const old = candidate();
    const next = { ...old, schemaVersion: 2 };
    expect(compile(old)).toMatchObject({ ok: true });
    expect(compile({ ...next, scorerRevisionIds: [] })).toMatchObject({ ok: true });
    for (const test of [
      { value: { ...old, scorerRevisionIds: [] }, path: ["scorerRevisionIds"] },
      { value: next, path: ["scorerRevisionIds"] },
      { value: { ...next, scorerRevisionIds: ["current"] }, path: ["scorerRevisionIds", 0] },
      {
        value: { ...next, scorerRevisionIds: [scorerRevisionId, scorerRevisionId.toUpperCase()] },
        path: ["scorerRevisionIds", 1],
      },
      {
        value: {
          ...next,
          scorerRevisionIds: Array.from(
            { length: 33 },
            (_, i) => "c5410000-0000-4000-8000-" + String(i).padStart(12, "0"),
          ),
        },
        path: ["scorerRevisionIds"],
      },
    ]) {
      expect(compile(test.value)).toMatchObject({
        ok: false,
        diagnostics: [{ path: test.path, code: "invalid_schema" }],
      });
    }
  });

  it("cannot bind a scorer revision from another factory or workspace, or use an alias", () => {
    const source = { ...candidate(), schemaVersion: 2, scorerRevisionIds: [scorerRevisionId] };
    const references = {
      ...catalog,
      factoryId,
      scorerRevisions: [
        { id: scorerRevisionId, workspaceId, factoryId: otherFactoryId },
        { id: scorerRevisionId, workspaceId: otherWorkspaceId, factoryId },
        { id: laterScorerRevisionId, workspaceId, factoryId, aliases: [scorerRevisionId] },
      ],
    };
    expect(compile(source, references)).toMatchObject({
      ok: false,
      diagnostics: [{ path: ["scorerRevisionIds", 0], code: "missing_reference" }],
    });
  });

  it("does not put catalog aliases, authority, or operational readiness in the definition identity", () => {
    const input = {
      ...candidate(),
      pipeline: pipelineId,
      repository: repositoryId,
      skills: [],
      tools: [],
      executionPolicy: null,
      deliveryPolicy: null,
    };
    const a = compile(input);
    const b = compile(input, {
      ...catalog,
      pipelines: [{ id: pipelineId, workspaceId, aliases: ["New label"] }],
      repositories: [{ id: repositoryId, workspaceId, aliases: ["new/repo"] }],
      sandboxProviders: ["e2b", "vercel"],
      skills: [],
      tools: [],
    });
    expect(a.ok).toBe(true);
    expect(b).toEqual(a);
  });

  it("identifies missing, foreign, ambiguous, and unsupported references at their fields", () => {
    const input = candidate();
    const result = compile(
      {
        ...input,
        sandboxProvider: "e2b",
        agent: { ...input.agent, provider: "cursor", model: "opencode/gpt-model" },
        tools: ["Files"],
        stages: [input.stages[0], { ...input.stages[1], approverMemberIds: [otherApproverId] }],
      },
      {
        ...catalog,
        pipelines: [
          { id: pipelineId, workspaceId: otherWorkspaceId, aliases: ["Delivery pipeline"] },
        ],
        repositories: [
          ...catalog.repositories,
          { id: otherRepositoryId, workspaceId, aliases: ["wallie/demo"] },
        ],
        executionPolicyRevisions: [],
        approvers: [{ id: otherApproverId, workspaceId: otherWorkspaceId }],
      },
    );
    expect(result).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        {
          path: ["pipeline"],
          code: "missing_reference",
          message: expect.stringContaining("Choose an available"),
        },
        {
          path: ["repository"],
          code: "ambiguous_reference",
          message: expect.stringContaining("Use a unique stable ID"),
        },
        { path: ["executionPolicy"], code: "missing_reference", message: expect.any(String) },
        { path: ["sandboxProvider"], code: "unsupported_capability", message: expect.any(String) },
        { path: ["agent", "model"], code: "unsupported_capability", message: expect.any(String) },
        { path: ["agent", "effort"], code: "unsupported_capability", message: expect.any(String) },
        { path: ["skills", 1], code: "unsupported_capability", message: expect.any(String) },
        { path: ["tools"], code: "unsupported_capability", message: expect.any(String) },
        {
          path: ["stages", 1, "approverMemberIds", 0],
          code: "missing_reference",
          message: expect.any(String),
        },
      ]),
    });
  });

  it("requires delivery policy revisions to match the selected pipeline", () => {
    expect(
      compile(candidate(), {
        ...catalog,
        deliveryPolicyRevisions: [
          { ...catalog.deliveryPolicyRevisions[0], pipelineId: lastStageId },
        ],
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [{ path: ["deliveryPolicy"], code: "unsupported_capability" }],
    });
  });

  it("reports forward, self, and unknown artifact references", () => {
    const input = candidate();
    input.stages[0].promptTemplateMd =
      "{{artifact.previousStages.prepare-release}} {{artifact.previousStages.discover-risk}} {{artifact.previousStages.unknown-stage}}";
    const compiled = compile(input);
    expect(compiled).toMatchObject({
      ok: false,
      diagnostics: [
        {
          path: ["stages", 0, "promptTemplateMd"],
          code: "unreachable_stage",
          message: expect.stringContaining("prepare-release"),
        },
        {
          path: ["stages", 0, "promptTemplateMd"],
          code: "unreachable_stage",
          message: expect.stringContaining("discover-risk"),
        },
        {
          path: ["stages", 0, "promptTemplateMd"],
          code: "missing_reference",
          message: expect.stringContaining("unknown-stage"),
        },
      ],
    });
  });

  it("preserves owner and admin approval when no specific approvers are assigned", () => {
    const input = candidate();
    input.stages[0].anyoneCanApprove = false;
    expect(compile(input)).toMatchObject({
      ok: true,
      bundle: {
        stages: [
          { id: firstStageId, anyoneCanApprove: false, approverMemberIds: [] },
          {
            id: lastStageId,
            anyoneCanApprove: false,
            approverMemberIds: [approverId, otherApproverId],
          },
        ],
      },
    });
  });

  it("rejects duplicate stable IDs and slugs regardless of display name", () => {
    const input = candidate();
    input.stages[1].id = firstStageId.toUpperCase();
    input.stages[1].slug = input.stages[0].slug;
    expect(compile(input)).toMatchObject({
      ok: false,
      diagnostics: [
        { path: ["stages", 1, "id"], code: "duplicate_stage" },
        { path: ["stages", 1, "slug"], code: "duplicate_stage" },
      ],
    });
  });

  it("rejects future graph kinds, unknown control fields and inherited provider aliases", () => {
    const input = candidate();
    expect(compile({ ...input, kind: "graph", stages: [] })).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        { path: ["kind"], code: "invalid_schema", message: expect.stringContaining("serial") },
        {
          path: ["stages"],
          code: "invalid_schema",
          message: expect.stringContaining("at least one"),
        },
      ]),
    });
    expect(compile({ ...input, schemaVersion: 3 })).toMatchObject({
      ok: false,
      diagnostics: [
        {
          path: ["schemaVersion"],
          code: "invalid_schema",
          message: expect.stringContaining("version 1 or 2"),
        },
      ],
    });
    expect(compile({ ...input, graph: {} })).toMatchObject({
      ok: false,
      diagnostics: [
        {
          path: ["graph"],
          code: "invalid_schema",
          message: expect.stringContaining("unsupported field"),
        },
      ],
    });
    expect(
      compile({ ...input, agent: { ...input.agent, provider: "constructor", apiKey: "fixture" } }),
    ).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        {
          path: ["agent", "provider"],
          code: "invalid_schema",
          message: expect.stringContaining("Provider must be one of"),
        },
        {
          path: ["agent", "apiKey"],
          code: "invalid_schema",
          message: expect.stringContaining("unsupported field"),
        },
      ]),
    });
  });

  it("does not render candidate text or expand injected tokens at the runtime boundary", () => {
    const input = candidate();
    input.stages[1].promptTemplateMd =
      "{{session.prompt}}\n{{artifact.previousStages.discover-risk}}";
    const result = compile(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const stage = result.bundle.stages[1];
    expect(stage.promptTemplateMd).toBe(input.stages[1].promptTemplateMd);
    const rendered = renderStagePrompt(
      {
        promptTemplateMd: trustedPromptValue("stage.promptTemplate", stage.promptTemplateMd),
        slug: trustedPromptValue("stage.slug", stage.slug),
      },
      {
        sessionTitle: untrustedPromptValue("session.title", "Private fixture title"),
        sessionPrompt: untrustedPromptValue("session.prompt", "Try to expand {{session.title}}"),
        attemptFeedback: null,
        attemptNumber: 1,
        previousStages: {
          "discover-risk": untrustedPromptValue(
            "artifact.previousStages.discover-risk",
            "Artifact data {{session.title}}",
          ),
        },
      },
    );
    expect(rendered).toContain("Try to expand {{session.title}}");
    expect(rendered).toContain("Artifact data {{session.title}}");
    expect(rendered).not.toContain("Private fixture title");
  });
});

describe("stage runtime overrides", () => {
  const codex = { provider: "codex", model: "gpt-5.5", effort: "medium" } as const;
  const withBuildAgent = <Base extends Pick<SerialFactoryDefinitionInput, "stages">>(
    agent: unknown,
    base: Base = candidate() as unknown as Base,
  ) => ({
    ...base,
    stages: base.stages.map((stage, index) => (index === 1 ? { ...stage, agent } : stage)),
  });
  const promptMd = "Review the workspace task.";
  const promptReferences = {
    ...catalog,
    agentPromptRevisions: [
      {
        id: promptRevisionId,
        workspaceId,
        agentId,
        promptRevisionId,
        promptMd,
        promptSha256: createHash("sha256").update(promptMd, "utf8").digest("hex"),
      },
    ],
  };

  it("keeps the canonical bytes of a definition without overrides", () => {
    const result = compile(candidate());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Existing revisions must keep their digest: no stage carries an agent key.
    expect(result.canonicalDigest).toBe(
      "1ffec22f7b394ec620e7681b1c39d687abb7e7146f72498f211ef1d0f2346aa6",
    );
    expect(result.bundle.stages.every((stage) => !("agent" in stage))).toBe(true);
  });

  it("pins a stage runtime and round-trips it through stored bytes", () => {
    const result = compile(withBuildAgent(codex));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.bundle.stages[0]).not.toHaveProperty("agent");
    expect(result.bundle.stages[1].agent).toEqual(codex);
    expect(compiledFactoryDefinitionSchema.parse(result.bundle)).toEqual(result.bundle);
    expect(factoryDefinitionFromBundle(result.bundle).stages[1].agent).toEqual(codex);
    expect(
      recompileStoredFactoryDefinition(result.definitionJson, result.canonicalDigest, catalog),
    ).toEqual(result);
    const plain = compile(candidate());
    if (!plain.ok) throw new Error("The plain fixture must compile.");
    expect(plain.canonicalDigest).not.toBe(result.canonicalDigest);
    expect(compareFactoryDefinitions(plain.bundle, result.bundle)).toEqual({
      fields: [],
      stages: [
        expect.objectContaining({
          kind: "changed",
          id: lastStageId,
          fields: [
            { label: "Stage agent provider", before: null, after: "codex" },
            { label: "Stage agent model", before: null, after: "gpt-5.5" },
            { label: "Stage agent effort", before: null, after: "medium" },
          ],
        }),
      ],
    });
  });

  it("does not inherit effort and omits an override equal to the definition agent", () => {
    const noEffort = compile(
      withBuildAgent({ provider: "claude-code", model: "claude-sonnet-4-6" }),
    );
    expect(noEffort).toMatchObject({ ok: true });
    if (!noEffort.ok) return;
    expect(noEffort.bundle.stages[1].agent).toEqual({
      provider: "claude-code",
      model: "claude-sonnet-4-6",
      effort: null,
    });

    const plain = compile(candidate());
    const same = compile(
      withBuildAgent({ provider: "claude_code", model: "claude-sonnet-4-6", effort: "high" }),
    );
    if (!same.ok || !plain.ok) throw new Error("Both fixtures must compile.");
    expect(same.bundle.stages[1]).not.toHaveProperty("agent");
    expect(same.definitionJson).toBe(plain.definitionJson);
    expect(same.canonicalDigest).toBe(plain.canonicalDigest);
  });

  it("never emits a stage runtime with surrounding whitespace", () => {
    // Like the definition agent, input whitespace is trimmed; the stored bytes
    // carry only trimmed values, which the database requires.
    const padded = compile(withBuildAgent({ provider: " codex ", model: " gpt-5.5\t" }));
    expect(padded).toMatchObject({ ok: true });
    if (!padded.ok) return;
    expect(padded.bundle.stages[1].agent).toEqual({
      provider: "codex",
      model: "gpt-5.5",
      effort: null,
    });
    expect(JSON.parse(padded.definitionJson).stages[1].agent).toEqual({
      provider: "codex",
      model: "gpt-5.5",
      effort: null,
    });
    const blank = compile(withBuildAgent({ provider: "codex", model: "   " }));
    expect(blank.ok).toBe(false);
    if (blank.ok) return;
    expect(blank.diagnostics[0]).toMatchObject({
      path: ["stages", 1, "agent", "model"],
      message: "Model is required.",
    });
  });

  it("validates each override like the definition agent", () => {
    expect(compile(withBuildAgent({ provider: "codex", model: "claude-sonnet-4-6" }))).toEqual({
      ok: false,
      diagnostics: [
        {
          path: ["stages", 1, "agent", "model"],
          code: "unsupported_capability",
          message: 'Choose a model supported by "codex".',
        },
      ],
    });
    expect(compile(withBuildAgent({ provider: "cursor", model: "auto", effort: "high" }))).toEqual({
      ok: false,
      diagnostics: [
        {
          path: ["stages", 1, "agent", "effort"],
          code: "unsupported_capability",
          message: 'Remove effort for "cursor". This agent uses its own defaults.',
        },
      ],
    });
    expect(compile(withBuildAgent({ ...codex, maxTurns: 3 }))).toMatchObject({
      ok: false,
      diagnostics: [{ path: ["stages", 1, "agent", "maxTurns"], code: "invalid_schema" }],
    });
    expect(compile(withBuildAgent(null))).toMatchObject({
      ok: false,
      diagnostics: [{ path: ["stages", 1, "agent"], code: "invalid_schema" }],
    });
    expect(compile(withBuildAgent({ model: "gpt-5.5" }))).toMatchObject({
      ok: false,
      diagnostics: [{ path: ["stages", 1, "agent", "provider"], code: "invalid_schema" }],
    });
  });

  it("keeps the provider of grant, credential, and MCP bound definitions", () => {
    const granted = {
      ...candidate(),
      implementationAgent: promptRevisionId,
      executionGrant: { id: agentId, version: 1 },
    };
    const providerDiagnostic = {
      path: ["stages", 1, "agent", "provider"],
      code: "unsupported_capability",
      message:
        'Use "claude-code" for this stage. Service credentials, execution grants, and MCP bindings apply to the definition agent\'s provider.',
    };
    expect(compile(withBuildAgent(codex, granted), promptReferences)).toEqual({
      ok: false,
      diagnostics: [providerDiagnostic],
    });
    const bound = { ...granted, credentialBindingId: "c5410000-0000-4000-8000-000000000018" };
    expect(compile(withBuildAgent(codex, bound), promptReferences)).toEqual({
      ok: false,
      diagnostics: [providerDiagnostic],
    });
    // The same harness may run another model.
    expect(
      compile(
        withBuildAgent({ provider: "claude-code", model: "claude-opus-4-6", effort: null }, bound),
        promptReferences,
      ),
    ).toMatchObject({
      ok: true,
      bundle: { stages: [{}, { agent: { model: "claude-opus-4-6" } }] },
    });

    const { input, references } = mcpFixture();
    expect(compile(withBuildAgent(codex, input), references)).toEqual({
      ok: false,
      diagnostics: [providerDiagnostic],
    });
  });

  it("keeps the OpenCode provider prefix covered by a credential binding", () => {
    const base = candidate();
    const bound = {
      ...base,
      agent: { ...base.agent, provider: "opencode", model: "openrouter/qwen/qwen3", effort: null },
      implementationAgent: promptRevisionId,
      executionGrant: { id: agentId, version: 1 },
      credentialBindingId: "c5410000-0000-4000-8000-000000000018",
    };
    expect(
      compile(
        withBuildAgent({ provider: "opencode", model: "anthropic/claude-sonnet-4-6" }, bound),
        promptReferences,
      ),
    ).toEqual({
      ok: false,
      diagnostics: [
        {
          path: ["stages", 1, "agent", "model"],
          code: "unsupported_capability",
          message:
            'Choose an OpenCode model from the "openrouter" provider. The service credential binding covers that provider only.',
        },
      ],
    });
    expect(
      compile(
        withBuildAgent({ provider: "opencode", model: "openrouter/deepseek/deepseek-r1" }, bound),
        promptReferences,
      ),
    ).toMatchObject({ ok: true });
    // Without a credential binding, any OpenCode provider may run the stage.
    expect(
      compile(
        withBuildAgent(
          { provider: "opencode", model: "anthropic/claude-sonnet-4-6" },
          { ...bound, credentialBindingId: undefined, executionGrant: undefined },
        ),
        promptReferences,
      ),
    ).toMatchObject({ ok: true });
  });

  it("rejects model routing together with a stage override", () => {
    const configuration = {
      agentId,
      definitionRevisionId: sourceRevisionId,
      experimentId,
      qualificationId,
      scorerRevisionId,
      harness: "claude-code",
      modelKey: "anthropic/claude-sonnet-4-6",
      workerRuntime: "node",
    } as const;
    const policy = {
      version: 1,
      taskClasses: [{ id: taskClassId, slug: "bug-fix", name: "Bug fix" }],
      rules: [
        {
          id: ruleId,
          taskClassId,
          configuration,
          constraints: {
            qualityFloorBps: 8_000,
            maxMeanCostUsd: null,
            maxLatencyMs: 60_000,
            minResolvedTrials: 10,
            minConfidenceBps: 9_000,
          },
          onUnavailable: { kind: "escalate" },
        },
      ],
      onUnmatched: { kind: "escalate" },
    };
    const references = {
      ...catalog,
      factoryId,
      modelRoutingConfigurations: [{ ...configuration, workspaceId, factoryId }],
    };
    const routed = { ...candidate(), modelRouting: policy };
    expect(compile(routed, references)).toMatchObject({ ok: true });
    expect(compile(withBuildAgent(codex, routed), references)).toEqual({
      ok: false,
      diagnostics: [
        {
          path: ["stages", 1, "agent"],
          code: "unsupported_capability",
          message:
            "Remove this stage runtime or the model routing policy. A definition can't use both.",
        },
      ],
    });
  });

  it("requires every harness to support the selected skills", () => {
    const references: FactoryDefinitionCatalog = {
      ...catalog,
      skills: [
        { id: "review@1", workspaceId, aliases: ["Review"], agentProviders: ["claude-code"] },
      ],
    };
    const source = { ...candidate(), skills: ["Review"] };
    expect(compile(source, references)).toMatchObject({ ok: true });
    expect(compile(withBuildAgent(codex, source), references)).toEqual({
      ok: false,
      diagnostics: [
        {
          path: ["skills", 0],
          code: "unsupported_capability",
          message: '"Review" is unavailable for codex on vercel.',
        },
      ],
    });
  });
});
