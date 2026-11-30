import { expect, it } from "vitest";

import type { WorkflowEditorCatalog } from "@/lib/factory-workflows/authoring-contracts";
import {
  draftProductDeliveryTemplate,
  workflowCodeTemplateDefaultAttempts,
} from "@/lib/factory-workflows/workflow-templates";

import { defaultDelegationPolicy, type WorkflowGraphDraft } from "./editor-graph";
import { productDeliveryGraphBlockers } from "./product-delivery-draft";

function id(value: number) {
  return `65520000-0000-4000-8000-${String(value).padStart(12, "0")}`;
}

const digest = "a".repeat(64);
const promptId = id(1);
const reviewerId = id(2);
const foremanId = id(3);
const implementationId = id(4);
const supportId = id(5);
const grantId = id(6);
const cursor = { id: id(7), createdAt: "2026-11-22T23:00:00.000123+00:00" };

function profile(profileId: string, promptRevisionId: string, canRunForeman: boolean) {
  return {
    id: profileId,
    digest,
    label: profileId,
    templateRole: { promptRevisionId, canRunForeman },
  };
}

function assignPrompt(graph: WorkflowGraphDraft, nodeId: string, promptRevisionId: string) {
  const node = graph.nodes.find((candidate) => candidate.id === nodeId);
  if (node?.kind === "review") node.reviewerPromptRevisionId = promptRevisionId;
  else if (node && "agentPromptRevisionId" in node) node.agentPromptRevisionId = promptRevisionId;
  else throw new Error(nodeId);
}

function ready() {
  const graph = draftProductDeliveryTemplate({
    grant: { id: grantId, version: 1 },
    budget: {
      ...defaultDelegationPolicy,
      maxAttempts: workflowCodeTemplateDefaultAttempts["product-delivery"],
    },
    finalApprovers: { anyoneCanApprove: true, memberIds: [] },
  });
  assignPrompt(graph, "triage.route", promptId);
  assignPrompt(graph, "work.implementation", promptId);
  assignPrompt(graph, "work.support", promptId);
  assignPrompt(graph, "work.review", reviewerId);
  const route = graph.routePolicy?.nodes["triage.route"];
  if (!route || !graph.delegationPolicy) throw new Error("Product delivery draft is incomplete.");
  route.foremanProfile = { definitionRevisionId: foremanId, definitionDigest: digest };
  graph.delegationPolicy = {
    ...graph.delegationPolicy,
    targets: {
      "work.implementation": { definitionRevisionId: implementationId, definitionDigest: digest },
      "work.support": { definitionRevisionId: supportId, definitionDigest: digest },
    },
  };
  const choices: WorkflowEditorCatalog = {
    prompts: [
      { id: promptId, label: "Writer" },
      { id: reviewerId, label: "Reviewer" },
    ],
    approvers: [],
    profiles: [
      profile(foremanId, promptId, true),
      profile(implementationId, promptId, false),
      profile(supportId, promptId, false),
    ],
    writers: [],
    grant: { id: grantId, version: 1 },
    nextCursors: { prompts: cursor, approvers: null, profiles: cursor, writers: null },
  };
  return { graph, choices };
}

function messages(graph: WorkflowGraphDraft, choices: WorkflowEditorCatalog) {
  return productDeliveryGraphBlockers(graph, choices).map(({ message }) => message);
}

it("accepts a complete product delivery graph while later catalog pages remain", () => {
  const { graph, choices } = ready();
  expect(messages(graph, choices)).toEqual([]);
});

it("reports pinned prompts that are missing even when another prompt page exists", () => {
  const { graph, choices } = ready();
  const missingAgentPrompt = id(8);
  const missingReviewerPrompt = id(9);
  assignPrompt(graph, "work.implementation", missingAgentPrompt);
  assignPrompt(graph, "work.review", missingReviewerPrompt);
  const implementation = choices.profiles.find((item) => item.id === implementationId);
  if (!implementation?.templateRole) throw new Error("missing implementation profile");
  implementation.templateRole.promptRevisionId = missingAgentPrompt;

  expect(messages(graph, choices)).toEqual([
    `Replace the unavailable agent prompt for work.implementation.`,
    `Replace the unavailable reviewer prompt for work.review.`,
  ]);
});

it("reports a pinned profile that is missing even when another profile page exists", () => {
  const { graph, choices } = ready();
  graph.delegationPolicy = {
    ...graph.delegationPolicy!,
    targets: {
      ...graph.delegationPolicy!.targets,
      "work.implementation": { definitionRevisionId: id(10), definitionDigest: digest },
    },
  };

  expect(messages(graph, choices)).toEqual([
    "Replace the unavailable execution profile for work.implementation.",
  ]);
});

it("rejects an unactivated delegated profile before publish", () => {
  const { graph, choices } = ready();
  const unactivated = { id: id(11), digest, label: "Not activated" };
  choices.profiles = [...choices.profiles, unactivated];
  graph.delegationPolicy = {
    ...graph.delegationPolicy!,
    targets: {
      ...graph.delegationPolicy!.targets,
      "work.implementation": {
        definitionRevisionId: unactivated.id,
        definitionDigest: unactivated.digest,
      },
    },
  };

  expect(messages(graph, choices)).toEqual([
    "Choose a delegated execution profile for work.implementation.",
  ]);
});

it("rejects a loaded foreman profile that cannot run Codex", () => {
  const { graph, choices } = ready();
  const foreman = choices.profiles.find((item) => item.id === foremanId);
  if (!foreman?.templateRole) throw new Error("missing foreman profile");
  foreman.templateRole.canRunForeman = false;

  expect(messages(graph, choices)).toEqual([
    "Choose a Codex Foreman execution profile for triage.route.",
  ]);
});
