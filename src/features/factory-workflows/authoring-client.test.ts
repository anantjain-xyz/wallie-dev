import { afterEach, expect, it, vi } from "vitest";

import {
  workflowAuthoringCommandSchema,
  type WorkflowAuthoringCommand,
} from "@/lib/factory-workflows/authoring-contracts";

import {
  checkWorkflowAuthoringCommand,
  reconcileWorkflowAuthoringCommand,
  submitWorkflowAuthoringCommand,
} from "./authoring-client";

function id(value: number) {
  return `65540000-0000-4000-8000-${String(value).padStart(12, "0")}`;
}

const endpoint = "/api/factory-workflow";
const workflowId = id(1);
const draftId = id(2);
const priorActivation = id(3);
const newActivation = id(4);
const laterActivation = id(5);
const digest = "a".repeat(64);
const baseDefinition = { activationId: id(6), revisionId: id(7), digest };
const graph = {
  schemaVersion: 1,
  kind: "graph",
  entryNodeId: "checkpoint",
  nodes: [{ id: "checkpoint", kind: "deterministic", operation: "checkpoint" }],
  edges: [],
  grants: [],
};

afterEach(() => vi.unstubAllGlobals());

it.each([
  { action: "save", expected: null, observed: null, moved: false },
  { action: "save", expected: null, observed: newActivation, moved: true },
  { action: "save", expected: priorActivation, observed: newActivation, moved: true },
  { action: "publish", expected: priorActivation, observed: newActivation, moved: false },
  { action: "publish", expected: priorActivation, observed: laterActivation, moved: true },
] as const)(
  "reconciles $action with activation $observed and an unchanged draft and base",
  async ({ action, expected, observed, moved }) => {
    const commandContext = {
      requestId: id(8),
      expected: {
        activationId: expected,
        draftId: action === "save" ? id(10) : draftId,
        baseDefinition,
      },
    };
    const command: WorkflowAuthoringCommand =
      action === "save"
        ? { ...commandContext, action, graph, rebase: false }
        : { ...commandContext, action };
    const result = {
      action,
      receipt: {
        draftId,
        digest,
        created: true,
        ...(action === "publish" ? { activationId: newActivation, graphRevisionId: id(9) } : {}),
      },
    };
    const snapshot = {
      workflowId,
      displayName: "Release",
      activationId: observed,
      draftId,
      draftDigest: digest,
      baseDefinition,
      draftBaseDefinition: baseDefinition,
      graph,
      recentDrafts: [],
      publishedDraftId: observed ? draftId : null,
      publishedGraphRevisionId: observed ? id(9) : null,
      selectedDraftId: draftId,
      selectedDraftGraph: graph,
      selectedDraftDigest: digest,
      selectedDraftBaseDefinition: baseDefinition,
    };
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(result))
      .mockResolvedValueOnce(Response.json(snapshot));
    vi.stubGlobal("fetch", fetch);

    const observedReceipt = await submitWorkflowAuthoringCommand(endpoint, command);
    expect(observedReceipt).toEqual(result);
    await expect(
      reconcileWorkflowAuthoringCommand(endpoint, workflowId, command, observedReceipt),
    ).resolves.toEqual({
      snapshot,
      moved,
    });
    const [url, init] = fetch.mock.calls[1] ?? [];
    expect(url).toBe(`${endpoint}?${new URLSearchParams({ draftId: result.receipt.draftId })}`);
    expect(init?.method ?? "GET").toBe("GET");
  },
);

it("uses a read-only receipt envelope that the mutation decoder rejects", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ result: null }));
  vi.stubGlobal("fetch", fetch);
  const command = {
    action: "save",
    requestId: id(8),
    expected: { draftId, activationId: null, baseDefinition },
    graph,
    rebase: false,
  } as const;
  await expect(checkWorkflowAuthoringCommand(endpoint, command)).resolves.toBeNull();
  expect(fetch).toHaveBeenCalledOnce();
  const [url, init] = fetch.mock.calls[0]!;
  expect(url).toBe(`${endpoint}?check=receipt`);
  expect(init?.method).toBe("POST");
  const body = JSON.parse(String(init?.body));
  expect(body).toEqual({ action: "check-receipt", command });
  expect(workflowAuthoringCommandSchema.safeParse(body).success).toBe(false);
});
