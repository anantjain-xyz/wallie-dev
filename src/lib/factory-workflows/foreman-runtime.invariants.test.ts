import { createHash } from "node:crypto";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { parseForemanPlan } from "./foreman-command";
import {
  runFactoryWorkflowForeman,
  type ForemanInferenceProvider,
  type ForemanRunSnapshot,
  type ForemanRunStore,
} from "./foreman-runtime";

const pin = {
  p_workspace_id: "workspace-1",
  p_factory_id: "factory-1",
  p_root_session_id: "root-1",
  p_expected_generation: 2,
  p_ownership_token: "owner-token",
  occurrenceId: "route-occurrence-1",
  nodeId: "route",
  workflowDigest: "a".repeat(64),
};
const identity = {
  foremanRunId: "foreman-1",
  workspaceId: pin.p_workspace_id,
  factoryId: pin.p_factory_id,
  rootSessionId: pin.p_root_session_id,
  routeOccurrenceId: pin.occurrenceId,
  nodeId: pin.nodeId,
  workflowDigest: pin.workflowDigest,
  generation: pin.p_expected_generation,
};
const agentPrompt = "Coordinate one work item.";

/** The instructions the model receives, and whether Wallie takes its answer. */
async function answer(output: string) {
  let run: ForemanRunSnapshot | null = null;
  let instructions = "";
  let status = "";
  const deadlineAt = new Date(Date.now() + 10_000).toISOString();
  const store: ForemanRunStore = {
    beginInference: async () => {
      run = { deadlineAt, identity, phase: "issued" };
      return {
        permit: {
          budget: {
            deadlineAt,
            maxCostUsd: 1,
            maxInputBytes: 49_152,
            maxOutputTokens: 8_192,
            maxTotalTokens: 32_768,
          },
          context: { children: [], destinationIds: ["child.first"], title: "Work", work: "Do it." },
          identity,
          issueId: "issue-1",
          profile: {
            encryptedCredential: "ciphertext",
            modelId: "model",
            providerRoute: "fixture",
          },
          prompt: {
            revisionId: "prompt-1",
            sha256: createHash("sha256").update(agentPrompt).digest("hex"),
            text: agentPrompt,
          },
        },
        status: "issued",
      };
    },
    dispatchCommand: async () => {
      throw new Error("Only the inference is under test.");
    },
    readRun: async () => run,
    settleInference: async (_pin, _run, _issue, outcome) => {
      status = outcome.status === "blocked" ? outcome.code : outcome.status;
      throw new Error("Only the inference is under test.");
    },
  };
  const invoke: ForemanInferenceProvider = async ({ messages }) => {
    instructions = messages[0]!.content;
    return {
      output,
      status: "completed",
      usage: { costUsd: 0.01, inputTokens: 10, outputTokens: 10 },
    };
  };
  await runFactoryWorkflowForeman({ invoke, pin, store }).catch(() => undefined);
  return { instructions, status };
}

const choose = (reason: string) => ({
  decision: { confidence: 0.9, destinationNodeId: "child.first", kind: "choose", reason },
  kind: "route",
});
const planOf = (fields: { promptMd?: string; reason?: string; title?: string }) =>
  JSON.stringify({
    commands: [
      choose(fields.reason ?? "Ready"),
      {
        kind: "delegate",
        promptMd: fields.promptMd ?? "Verify it.",
        targetNodeId: "child.first",
        title: fields.title ?? "Delegate work",
      },
    ],
    version: 1,
  });

const LIMITS: Record<string, { least?: number; plan: (value: number) => string; stated: RegExp }> =
  {
    "delegated prompt": {
      plan: (value) => planOf({ promptMd: "p".repeat(value) }),
      stated: /"promptMd" of at most (\d+) characters/,
    },
    "delegated title": {
      plan: (value) => planOf({ title: "t".repeat(value) }),
      stated: /"title" of at most (\d+) characters/,
    },
    "plan in bytes": {
      least: 300,
      // Wide characters reach the byte limit before the character limit.
      plan: (value) => {
        const rest = value - Buffer.byteLength(planOf({ promptMd: "" }));
        return planOf({ promptMd: "é".repeat(Math.floor(rest / 2)) + "p".repeat(rest % 2) });
      },
      stated: /whole JSON has at most (\d+) bytes/,
    },
    "route reason": {
      plan: (value) => planOf({ reason: "r".repeat(value) }),
      stated: /"reason" has at most (\d+) characters/,
    },
  };

describe("the foreman instructions", () => {
  it.each(Object.entries(LIMITS))(
    "state the largest %s that Wallie accepts",
    async (_, { least = 1, plan, stated }) => {
      const { instructions } = await answer(planOf({}));
      const most = Number(stated.exec(instructions)?.[1]);
      expect(most).toBeGreaterThan(0);
      expect((await answer(plan(most))).status).toBe("accepted");
      expect((await answer(plan(most + 1))).status).toBe("invalid_plan");

      fc.assert(
        fc.property(fc.nat(), fc.integer({ max: 500, min: 1 }), (within, beyond) => {
          const parses = (value: number) => parseForemanPlan(plan(value)).status === "parsed";
          expect([parses(least + (within % (most - least))), parses(most + beyond)]).toEqual([
            true,
            false,
          ]);
        }),
      );
    },
  );
});
