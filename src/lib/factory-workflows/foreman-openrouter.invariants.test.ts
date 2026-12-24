import { createHash } from "node:crypto";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { untrustedPromptValue, verifyPromptBoundary } from "@/lib/pipeline/prompt-safety";

import type { WorkflowOccurrencePin } from "./deterministic-command";
import { createOpenRouterForemanProvider } from "./foreman-openrouter";

const id = (suffix: number) => `c1000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const pin: WorkflowOccurrencePin = {
  p_root_session_id: id(1),
  p_workspace_id: id(2),
  p_factory_id: id(3),
  p_ownership_token: id(4),
  p_expected_generation: 7,
  occurrenceId: id(5),
  nodeId: "route",
  workflowDigest: "a".repeat(64),
};
const modelId = "anthropic/claude-opus-5.5";
const promptMd = "Route the work.";
const issue = {
  status: "issued",
  foremanRunId: id(6),
  issueId: id(7),
  rootSessionId: pin.p_root_session_id,
  workspaceId: pin.p_workspace_id,
  factoryId: pin.p_factory_id,
  routeOccurrenceId: pin.occurrenceId,
  routeNodeId: pin.nodeId,
  workflowDigest: pin.workflowDigest,
  executionGeneration: pin.p_expected_generation,
  agentProvider: "opencode",
  model: `openrouter/${modelId}`,
  promptRevisionId: id(8),
  promptSha256: createHash("sha256").update(promptMd).digest("hex"),
  promptMd,
  encryptedCredential: "synthetic-ciphertext",
  reservedTokens: 6000,
  reservedCostUsd: 0.2,
  maxInputBytes: 49_152,
  maxOutputTokens: 4096,
  deadlineAt: "2099-01-01T00:00:00+00:00",
  parentSessionId: id(1),
  sourceCheckpointRunId: null,
  title: "Task",
  taskPromptMd: "Summarize.",
  allowedDestinationIds: ["child-task"],
  offeredChildren: [],
};
const userMessage = [
  untrustedPromptValue("session.title", issue.title),
  untrustedPromptValue("session.prompt", issue.taskPromptMd),
  untrustedPromptValue(
    "foreman.context",
    JSON.stringify({ destinations: issue.allowedDestinationIds, children: [] }),
  ),
]
  .map(verifyPromptBoundary)
  .join("\n\n");

type Endpoint = {
  pricing: { prompt: string; completion: string };
  supported_parameters?: string[];
};
type Body = Record<string, unknown> & {
  max_tokens: number;
  provider: { require_parameters: boolean; max_price: { prompt: number; completion: number } };
};

/** Prices are whole nano-dollars per token, low enough that the reserve always covers a call. */
const usdPerToken = (nano: number) => (nano / 1e9).toFixed(9);
const endpoint: fc.Arbitrary<Endpoint> = fc.record(
  {
    pricing: fc.record({
      prompt: fc.integer({ min: 0, max: 5_000 }).map(usdPerToken),
      completion: fc.integer({ min: 0, max: 25_000 }).map(usdPerToken),
    }),
    supported_parameters: fc.subarray(["max_tokens", "response_format", "temperature", "tools"]),
  },
  { requiredKeys: ["pricing"] },
);

/** Runs one foreman attempt against the endpoint list and returns the paid requests it sent. */
async function attempt(endpoints: Endpoint[]) {
  const paid: Body[] = [];
  const infer = createOpenRouterForemanProvider({
    issued: issue,
    pin,
    decrypt: () => "sk-or-v1-foremanOpenRouterFixtureOnlyKey0123456789",
    fetcher: async (url, init) => {
      if (String(url).endsWith("/endpoints"))
        return Response.json({ data: { id: modelId, endpoints } });
      paid.push(JSON.parse(String(init?.body)) as Body);
      return Response.json({
        id: "gen-fixture",
        model: modelId,
        choices: [{ finish_reason: "stop", message: { role: "assistant", content: "{}" } }],
        usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50, cost: 0.001 },
      });
    },
  });
  const outcome = await infer({
    profile: {
      modelId: issue.model,
      providerRoute: "openrouter",
      encryptedCredential: issue.encryptedCredential,
    },
    messages: [
      { role: "system", content: `Return a JSON foreman plan.\n\n${promptMd}` },
      { role: "user", content: userMessage },
    ],
    toolChoice: "none",
    maxOutputTokens: issue.maxOutputTokens,
    signal: new AbortController().signal,
  });
  return { status: outcome.status, paid };
}

describe("OpenRouter foreman invariants", () => {
  // Fix: daeb4989 (#1266)
  it("pays only for endpoints that honour every parameter it sends, max_tokens included, and caps the price at the dearest of them", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(endpoint, { minLength: 1, maxLength: 5 }), async (endpoints) => {
        const { status, paid } = await attempt(endpoints);
        const supports = (parameters: string[]) =>
          endpoints.filter(({ supported_parameters = [] }) =>
            parameters.every((parameter) => supported_parameters.includes(parameter)),
          );
        if (supports(["max_tokens"]).length === 0) {
          expect({ status, paid }).toEqual({ status: "blocked", paid: [] });
          return;
        }

        expect({ status, calls: paid.length }).toEqual({ status: "completed", calls: 1 });
        const { max_tokens, provider, ...body } = paid[0]!;
        expect(max_tokens).toBeGreaterThan(0);
        expect(max_tokens).toBeLessThanOrEqual(issue.maxOutputTokens);
        expect(provider.require_parameters).toBe(true);

        const honouring = supports([
          "max_tokens",
          ...("response_format" in body ? ["response_format"] : []),
        ]);
        const dearest = (kind: "prompt" | "completion") =>
          Math.max(...honouring.map(({ pricing }) => Number(pricing[kind]) * 1e6));
        expect(provider.max_price.prompt).toBeCloseTo(dearest("prompt"), 6);
        expect(provider.max_price.completion).toBeCloseTo(dearest("completion"), 6);
      }),
      { numRuns: 200 },
    );
  });
});
