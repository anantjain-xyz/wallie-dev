import { createHash } from "node:crypto";
import fc from "fast-check";
import { expect, it, vi } from "vitest";

import { agentModelCatalog } from "@/lib/agent-config/model-catalog";
import { untrustedPromptValue, verifyPromptBoundary } from "@/lib/pipeline/prompt-safety";

import type { WorkflowOccurrencePin } from "./deterministic-command";
import { createOpenAiForemanProvider } from "./foreman-openai";
import { createOpenRouterForemanProvider } from "./foreman-openrouter";
import { FOREMAN_MODELS, foremanProfileBlocker } from "./foreman-provider-route";

const id = (suffix: number) => `d1000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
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
const promptMd = "Route the scoped Factory work.";

/** Whether the worker's transport for a fresh ticket of this profile sends anything to its API. */
async function workerCallsProvider(agentProvider: string, model: string) {
  const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 503 }));
  const issued = {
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
    agentProvider,
    model,
    promptRevisionId: id(8),
    promptSha256: createHash("sha256").update(promptMd).digest("hex"),
    promptMd,
    encryptedCredential: "sealed",
    reservedTokens: 6000,
    reservedCostUsd: 0.2,
    maxInputBytes: 49_152,
    maxOutputTokens: 4096,
    deadlineAt: "2999-01-01T00:00:00+00:00",
    parentSessionId: id(1),
    sourceCheckpointRunId: null,
    title: "Task",
    taskPromptMd: "Summarize.",
    allowedDestinationIds: ["child-task"],
    offeredChildren: [],
  };
  const user = [
    untrustedPromptValue("session.title", issued.title),
    untrustedPromptValue("session.prompt", issued.taskPromptMd),
    untrustedPromptValue(
      "foreman.context",
      JSON.stringify({ destinations: issued.allowedDestinationIds, children: [] }),
    ),
  ];
  for (const { create, providerRoute, apiKey } of [
    {
      create: createOpenAiForemanProvider,
      providerRoute: "openai",
      apiKey: "sk-proj-invariant_fixture_only_key",
    },
    {
      create: createOpenRouterForemanProvider,
      providerRoute: "openrouter",
      apiKey: "sk-or-v1-invariantFixtureOnlyKey0123456789",
    },
  ] as const) {
    await create({ issued, pin, fetcher, decrypt: () => apiKey })({
      profile: { modelId: model, providerRoute, encryptedCredential: issued.encryptedCredential },
      messages: [
        { role: "system", content: `Return a plan.\n\n${promptMd}` },
        { role: "user", content: user.map(verifyPromptBoundary).join("\n\n") },
      ],
      toolChoice: "none",
      maxOutputTokens: issued.maxOutputTokens,
      signal: new AbortController().signal,
    });
  }
  return fetcher.mock.calls.length > 0;
}

const slug = fc.stringMatching(/^[a-z0-9][a-z0-9._-]{0,12}[a-z0-9]$/);
const knownModel = fc.constantFrom(
  ...FOREMAN_MODELS.codex,
  ...Object.values(agentModelCatalog()).flatMap(({ alternatives, recommended }) =>
    [recommended, ...alternatives].map((entry) => entry.id),
  ),
);
const openRouterModel = fc
  .tuple(slug, slug)
  .map(([author, model]) => `openrouter/${author}/${model}`);
const model = fc.oneof(
  { arbitrary: knownModel, weight: 3 },
  { arbitrary: openRouterModel, weight: 2 },
  // One edit away from a model that works: an alias, a variant, another case, a nested path.
  {
    arbitrary: fc
      .tuple(
        fc.oneof(knownModel, openRouterModel),
        fc.constantFrom<(value: string) => string>(
          (value) => `${value}-next`,
          (value) => `${value}:free`,
          (value) => value.replace("openrouter/", "openrouter/~"),
          (value) => `${value}/nested`,
          (value) => ` ${value}`,
          (value) => value.toUpperCase(),
          (value) => value.slice(0, -1),
          (value) => `openrouter/openai/${value}`,
        ),
      )
      .map(([value, edit]) => edit(value)),
    weight: 3,
  },
  { arbitrary: slug.map((value) => `gpt-${value}`), weight: 1 },
  { arbitrary: fc.string(), weight: 1 },
);
const provider = fc.constantFrom("codex", "codex", "opencode", "opencode", "claude-code", "pi");

// Fix: daeb4989 (#1266)
it("offers a profile as a foreman exactly when the worker's transport would call its provider", async () => {
  await fc.assert(
    fc.asyncProperty(provider, model, async (agentProvider, agentModel) => {
      const offered =
        foremanProfileBlocker({ provider: agentProvider, model: agentModel }) === null;
      expect(offered).toBe(await workerCallsProvider(agentProvider, agentModel));
    }),
    {
      numRuns: 400,
      examples: FOREMAN_MODELS.codex.map((listed): [string, string] => ["codex", listed]),
    },
  );
});
