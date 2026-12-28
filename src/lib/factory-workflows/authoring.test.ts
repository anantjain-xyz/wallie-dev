import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";

import { serializeFactoryDefinition } from "@/lib/factory-definitions/serialization";
import { canonicalizeWorkflowGraph } from "@/lib/factory-definitions/workflow-compiler";
import {
  workflowDraftGraphSchema,
  workflowGraphSchema,
} from "@/lib/factory-definitions/workflow-schema";
import type { Database } from "@/lib/supabase/database.types";

import { mutateWorkflowAuthoring } from "./authoring";
import {
  type WorkflowAuthoringCommand,
  type WorkflowAuthoringSnapshot,
} from "./authoring-contracts";
import {
  draftProductDeliveryTemplate,
  materializeWorkflowTemplate,
  workflowCodeTemplateDefaultAttempts,
} from "./workflow-templates";

function id(value: number) {
  return `65540000-0000-4000-8000-${String(value).padStart(12, "0")}`;
}

const definitionJson = JSON.stringify({
  schemaVersion: 1,
  kind: "serial",
  sandboxProvider: "vercel",
  pipelineId: id(15),
  repositoryId: id(16),
  executionPolicyRevisionId: id(17),
  deliveryPolicyRevisionId: null,
  operatingRulesMd: "",
  skillIds: [],
  toolIds: [],
  operatingRuleStageIds: [],
  agent: {
    provider: "claude-code",
    model: "claude-sonnet-4-6",
    effort: "high",
    concurrencyLimit: 1,
    stallTimeoutMs: 90_000,
    maxRetries: 1,
    maxTurns: 12,
  },
  stages: [
    { id: id(18), slug: "plan", name: "Plan", anyoneCanApprove: true, previousStageIds: [] },
  ],
});
const scope = { workspaceId: id(1), factoryId: id(2), workflowId: id(3), actorUserId: id(4) };
const digest = createHash("sha256").update(definitionJson).digest("hex");
const baseDefinition = { activationId: id(5), revisionId: id(6), digest };
const graphInput = {
  schemaVersion: 1,
  kind: "graph",
  entryNodeId: "review",
  nodes: [
    { id: "review", kind: "human-gate", anyoneCanApprove: false, approverMemberIds: [id(7)] },
  ],
  edges: [],
  grants: [],
};
const graph = workflowGraphSchema.parse(graphInput);
const draftId = id(8);
const expected = { baseDefinition, draftId, activationId: null };
const unpublished: WorkflowAuthoringSnapshot = {
  workflowId: scope.workflowId,
  displayName: "Release",
  baseDefinition,
  draftId,
  activationId: null,
  draftDigest: digest,
  draftBaseDefinition: baseDefinition,
  graph,
  recentDrafts: [],
  publishedDraftId: null,
  publishedGraphRevisionId: null,
  selectedDraftId: null,
  selectedDraftGraph: null,
  selectedDraftDigest: null,
  selectedDraftBaseDefinition: null,
};
const budget = {
  maxChildren: 4,
  maxConcurrentChildren: 2,
  maxTotalTokens: 80_000,
  maxCostUsd: 10,
  maxTokensPerAttempt: 10_000,
  maxCostUsdPerAttempt: 1,
};
const receiptRequest = "find_factory_workflow_authoring_receipt";
const authorityRead = "read_factory_workflow_authoring";

function fixture(
  action: "save" | "publish",
  {
    compilation,
    recheck = "committed",
  }: {
    compilation?: "inactive" | "missing" | "throws" | "incomplete-product";
    recheck?: "committed" | "miss" | "denied";
  } = {},
) {
  const command: WorkflowAuthoringCommand =
    action === "save"
      ? { action, requestId: id(9), expected, graph, rebase: false }
      : { action, requestId: id(9), expected };
  const savedReceipt = { draftId, digest, created: false };
  const receipt =
    action === "save"
      ? savedReceipt
      : { ...savedReceipt, activationId: id(10), graphRevisionId: id(11) };
  const snapshot: WorkflowAuthoringSnapshot = {
    ...unpublished,
    ...(compilation === "incomplete-product"
      ? { template: { id: "product-delivery", version: 1 } }
      : {}),
    activationId: id(10),
    publishedDraftId: draftId,
    publishedGraphRevisionId: id(11),
    ...(action === "publish"
      ? {
          selectedDraftId: draftId,
          selectedDraftGraph: graph,
          selectedDraftDigest: digest,
          selectedDraftBaseDefinition: baseDefinition,
        }
      : {}),
  };
  const requests: string[] = [];
  const fingerprints: string[] = [];
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const resource = new URL(String(input)).pathname.split("/").at(-1) ?? "";
    requests.push(resource);
    if (resource === authorityRead) return Response.json(snapshot);
    if (resource === receiptRequest) {
      const body = JSON.parse(String(init?.body));
      expect(body).toMatchObject({
        p_request_id: command.requestId,
        p_actor_user_id: scope.actorUserId,
        p_action: action,
        p_request_fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
      fingerprints.push(body.p_request_fingerprint);
      if (!compilation) return Response.json(receipt);
      if (fingerprints.length === 1 || recheck === "miss") return Response.json(null);
      return recheck === "denied"
        ? Response.json(
            { code: "42501", message: "Factory manager access is required." },
            { status: 403 },
          )
        : Response.json(receipt);
    }
    if (compilation && resource === "factory_definition_revisions") {
      if (compilation === "throws") {
        return Response.json(
          { code: "read_failed", message: "Could not read the base." },
          { status: 400 },
        );
      }
      return Response.json(compilation === "missing" ? [] : [{ definition_json: definitionJson }]);
    }
    if (compilation === "inactive" && resource === "workspace_members") return Response.json([]);
    if (compilation === "incomplete-product" && resource === "github_repositories") {
      return Response.json([{ id: id(16), full_name: "my-org/my-repo" }]);
    }
    throw new Error(`Unexpected authoring request: ${resource}`);
  });
  const client = createClient<Database>("http://127.0.0.1:1", "fixture-key", { global: { fetch } });
  return {
    command,
    invoke: (input = command) => mutateWorkflowAuthoring(client, () => client, scope, input),
    requests,
    fingerprints,
    result: { ok: true, action, receipt },
  };
}

it.each(["save", "publish"] as const)(
  "recovers %s before reading live graph references",
  async (action) => {
    const { invoke, requests, result } = fixture(action);
    await expect(invoke()).resolves.toEqual(result);
    expect(requests).toEqual([authorityRead, receiptRequest]);
  },
);

it("uses the same Save fingerprint only for the same command", async () => {
  const { command, invoke, fingerprints } = fixture("save");
  if (command.action !== "save") throw new Error("Expected a Save command.");
  await invoke();
  await invoke();
  await invoke({
    ...command,
    graph: {
      ...graphInput,
      nodes: [{ ...graphInput.nodes[0], approverMemberIds: [id(14)] }],
    },
  });
  expect(fingerprints).toHaveLength(3);
  expect(fingerprints[0]).toBe(fingerprints[1]);
  expect(fingerprints[0]).not.toBe(fingerprints[2]);
});

it.each([
  ["save", "inactive", ["factory_definition_revisions", "workspace_members"]],
  ["publish", "missing", ["factory_definition_revisions"]],
  ["publish", "throws", ["factory_definition_revisions"]],
] as const)(
  "recovers %s after a concurrent commit while compilation is %s",
  async (action, compilation, liveReads) => {
    const { invoke, requests, fingerprints, result } = fixture(action, { compilation });
    await expect(invoke()).resolves.toEqual(result);
    expect(requests).toEqual([authorityRead, receiptRequest, ...liveReads, receiptRequest]);
    expect(fingerprints).toEqual([fingerprints[0], fingerprints[0]]);
  },
);

it("preserves the live diagnostics when no exact receipt committed", async () => {
  const { invoke, fingerprints } = fixture("save", { compilation: "inactive", recheck: "miss" });
  await expect(invoke()).resolves.toMatchObject({ status: 422, diagnostics: expect.any(Array) });
  expect(fingerprints).toHaveLength(2);
});

it("preserves a thrown live-read failure when no exact receipt committed", async () => {
  const { invoke, fingerprints } = fixture("publish", { compilation: "throws", recheck: "miss" });
  await expect(invoke()).rejects.toMatchObject({ code: "read_failed" });
  expect(fingerprints).toHaveLength(2);
});

it("rejects receipt recovery after manager access was revoked", async () => {
  const { invoke, fingerprints } = fixture("save", { compilation: "inactive", recheck: "denied" });
  await expect(invoke()).rejects.toMatchObject({ code: "42501" });
  expect(fingerprints).toHaveLength(2);
});

it("returns the missing Product delivery runtime settings before publication", async () => {
  const { invoke, requests } = fixture("publish", {
    compilation: "incomplete-product",
    recheck: "miss",
  });
  const result = await invoke();
  expect(result).toMatchObject({
    status: 422,
    diagnostics: [
      { message: "Select an implementation agent prompt revision." },
      { message: "Select an execution grant instead of Use session creator." },
      { message: "Bind a service credential to the execution grant." },
      { message: "Pin a delivery policy revision with required validation evidence." },
    ],
  });
  expect(requests).not.toContain("publish_factory_workflow_authoring_draft");
});

it.each([baseDefinition, null])(
  "saves the Product delivery starter with unconfigured prompts and profiles for base %j",
  async (base) => {
    const workingGraph = workflowDraftGraphSchema.parse(
      draftProductDeliveryTemplate({
        finalApprovers: { anyoneCanApprove: true, memberIds: [] },
        budget: {
          ...budget,
          maxAttempts: workflowCodeTemplateDefaultAttempts["product-delivery"],
        },
      }),
    );
    const snapshot = {
      ...unpublished,
      template: { id: "product-delivery", version: 1 },
      baseDefinition: base,
      draftId: null,
      draftDigest: null,
      draftBaseDefinition: null,
      graph: null,
    } satisfies WorkflowAuthoringSnapshot;
    const client = createClient<Database>("http://127.0.0.1:1", "fixture-key", {
      global: {
        fetch: async (input, init) => {
          const resource = new URL(String(input)).pathname.split("/").at(-1);
          if (resource === authorityRead) return Response.json(snapshot);
          if (resource === receiptRequest) return Response.json(null);
          if (resource !== "save_factory_workflow_authoring_draft") {
            throw new Error(`Unexpected authoring lookup before saving: ${resource}`);
          }
          const rpc = JSON.parse(String(init?.body));
          expect(rpc.p_expected_base_activation_id).toBe(base?.activationId);
          expect(rpc.p_expected_base_revision_id).toBe(base?.revisionId);
          expect(rpc.p_expected_base_digest).toBe(base?.digest);
          expect(JSON.parse(rpc.p_workflow_json)).toEqual({
            ...workingGraph,
            nodes: expect.arrayContaining(workingGraph.nodes),
            edges: expect.arrayContaining(workingGraph.edges),
          });
          expect(rpc.p_workflow_digest).toBe(
            createHash("sha256").update(rpc.p_workflow_json).digest("hex"),
          );
          return Response.json({ draftId, digest: rpc.p_workflow_digest, created: true });
        },
      },
    });
    await expect(
      mutateWorkflowAuthoring(client, () => client, scope, {
        action: "save",
        requestId: id(9),
        expected: { ...expected, draftId: null, baseDefinition: base },
        graph: workingGraph,
        rebase: false,
      }),
    ).resolves.toMatchObject({ ok: true, action: "save", receipt: { draftId } });
  },
);

const undefinedRule = (key: string) => ({
  code: "invalid_review",
  message: expect.stringContaining(`does not mention rule key "${key}"`),
});

it.each([
  ["save", "Review the code for security.", [undefinedRule("scope"), undefinedRule("validation")]],
  ["save", "- scope: only what was asked", [undefinedRule("validation")]],
  ["save", "- scope: only what was asked\n- validation: tests cover the change", []],
  [
    "publish",
    "Review the code for security.",
    [undefinedRule("scope"), undefinedRule("validation")],
  ],
  ["publish", "- scope: only what was asked\n- validation: tests cover the change", []],
] as const)(
  "checks the scoped-fix rule keys against the chosen reviewer prompt on %s: %s",
  async (action, reviewerPrompt, diagnostics) => {
    const reviewerId = id(20);
    const role = {
      promptRevisionId: id(21),
      profile: { definitionRevisionId: id(22), definitionDigest: digest },
    };
    const template = materializeWorkflowTemplate({
      templateId: "scoped-fix",
      finalApprovers: { anyoneCanApprove: true, memberIds: [] },
      grant: { id: id(23), version: 1 },
      budget: { ...budget, maxAttempts: workflowCodeTemplateDefaultAttempts["scoped-fix"] },
      implementation: role,
      supporting: role,
      reviewer: { promptRevisionId: reviewerId, ruleIds: ["scope", "validation"] },
    });
    const draft = canonicalizeWorkflowGraph(
      workflowGraphSchema.parse({
        ...template,
        grants: [],
        nodes: template.nodes.map((node) =>
          node.kind === "agent" ? { ...node, grantId: undefined } : node,
        ),
      }),
    );
    const draftDigest = serializeFactoryDefinition(draft).canonicalDigest;
    const written: string[] = [];
    const client = createClient<Database>("http://127.0.0.1:1", "fixture-key", {
      global: {
        fetch: async (input) => {
          const resource = new URL(String(input)).pathname.split("/").at(-1) ?? "";
          switch (resource) {
            case authorityRead:
              return Response.json({
                ...unpublished,
                selectedDraftId: draftId,
                selectedDraftGraph: draft,
                selectedDraftDigest: draftDigest,
                selectedDraftBaseDefinition: baseDefinition,
              } satisfies WorkflowAuthoringSnapshot);
            case receiptRequest:
              return Response.json(null);
            case "factory_definition_revisions":
              return Response.json([{ definition_json: definitionJson }]);
            case "factory_agent_prompt_revisions":
              return Response.json([
                { id: role.promptRevisionId, workspace_id: id(1), prompt_md: "Make the change." },
                { id: reviewerId, workspace_id: id(1), prompt_md: reviewerPrompt },
              ]);
          }
          written.push(resource);
          return Response.json({
            draftId,
            digest: draftDigest,
            created: true,
            ...(action === "publish" ? { activationId: id(10), graphRevisionId: id(11) } : {}),
          });
        },
      },
    });
    const result = await mutateWorkflowAuthoring(
      client,
      () => client,
      scope,
      action === "save"
        ? { action, requestId: id(9), expected, graph: draft, rebase: false }
        : { action, requestId: id(9), expected },
    );
    expect(result).toMatchObject(
      diagnostics.length ? { ok: false, status: 422, diagnostics } : { ok: true, action },
    );
    expect(written).toHaveLength(diagnostics.length ? 0 : 1);
  },
);

it("deletes an unpublished workflow without checking a save or publish receipt", async () => {
  const requests: string[] = [];
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const resource = new URL(String(input)).pathname.split("/").at(-1) ?? "";
    requests.push(resource);
    if (resource === authorityRead) return Response.json(unpublished);
    if (resource !== "discard_factory_workflow_authoring") {
      throw new Error(`Unexpected delete request: ${resource}`);
    }
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({
      p_actor_user_id: scope.actorUserId,
      p_workflow_id: scope.workflowId,
      p_request_id: id(9),
      p_request_fingerprint: createHash("sha256")
        .update(
          JSON.stringify({ action: "delete", requestId: id(9), workflowId: scope.workflowId }),
        )
        .digest("hex"),
    });
    return Response.json({ workflowId: scope.workflowId, discarded: true });
  });
  const client = createClient<Database>("http://127.0.0.1:1", "fixture-key", { global: { fetch } });
  await expect(
    mutateWorkflowAuthoring(client, () => client, scope, { action: "delete", requestId: id(9) }),
  ).resolves.toEqual({
    ok: true,
    action: "delete",
    receipt: { workflowId: scope.workflowId, discarded: true },
  });
  expect(requests).toEqual([authorityRead, "discard_factory_workflow_authoring"]);
});

it("asks the discard RPC when the draft is no longer visible", async () => {
  const requests: string[] = [];
  const fetch = vi.fn(async (input: string | URL | Request) => {
    const resource = new URL(String(input)).pathname.split("/").at(-1) ?? "";
    requests.push(resource);
    if (resource === authorityRead) return Response.json(null);
    if (resource !== "discard_factory_workflow_authoring") {
      throw new Error(`Unexpected hidden delete request: ${resource}`);
    }
    return Response.json({ workflowId: scope.workflowId, discarded: false });
  });
  const client = createClient<Database>("http://127.0.0.1:1", "fixture-key", { global: { fetch } });
  await expect(
    mutateWorkflowAuthoring(client, () => client, scope, { action: "delete", requestId: id(9) }),
  ).resolves.toEqual({
    ok: true,
    action: "delete",
    receipt: { workflowId: scope.workflowId, discarded: false },
  });
  expect(requests).toEqual([authorityRead, "discard_factory_workflow_authoring"]);
});

it("refuses to delete a published workflow before calling the database", async () => {
  const requests: string[] = [];
  const fetch = vi.fn(async (input: string | URL | Request) => {
    const resource = new URL(String(input)).pathname.split("/").at(-1) ?? "";
    requests.push(resource);
    if (resource === authorityRead) {
      return Response.json({
        ...unpublished,
        activationId: id(10),
        publishedDraftId: draftId,
        publishedGraphRevisionId: id(11),
      } satisfies WorkflowAuthoringSnapshot);
    }
    throw new Error(`Unexpected published delete request: ${resource}`);
  });
  const client = createClient<Database>("http://127.0.0.1:1", "fixture-key", { global: { fetch } });
  await expect(
    mutateWorkflowAuthoring(client, () => client, scope, { action: "delete", requestId: id(9) }),
  ).resolves.toEqual({
    ok: false,
    status: 409,
    error: "A published workflow cannot be deleted.",
  });
  expect(requests).toEqual([authorityRead]);
});
