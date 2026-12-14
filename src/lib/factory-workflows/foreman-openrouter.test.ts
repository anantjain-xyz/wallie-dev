import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { untrustedPromptValue, verifyPromptBoundary } from "@/lib/pipeline/prompt-safety";
import { decryptSecretValue, encryptSecretValue } from "@/lib/secrets/crypto";

import type { WorkflowOccurrencePin } from "./deterministic-command";
import { createOpenRouterForemanProvider } from "./foreman-openrouter";
import type { ForemanInferenceProvider } from "./foreman-runtime";

type ProviderRequest = Parameters<ForemanInferenceProvider>[0];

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
const environment = { WALLIE_ENCRYPTION_KEY: "fixture-only-local-encryption-key" };
const apiKey = "sk-or-v1-foremanOpenRouterFixtureOnlyKey0123456789";
const modelId = "anthropic/claude-opus-5.5";
const providerReceiptId = "gen-1765000000-ForemanFixture";
const plan = JSON.stringify({
  version: 1,
  commands: [{ kind: "route", decision: { kind: "unresolved", reason: "Confirm the task." } }],
});
// USD per token: $5 / $25 per million on one endpoint, cheaper on another.
const endpoints = [
  {
    provider_name: "Anthropic",
    pricing: { prompt: "0.000005", completion: "0.000025", request: "0" },
    supported_parameters: ["max_tokens", "response_format", "structured_outputs"],
  },
  {
    provider_name: "Other",
    pricing: { prompt: "0.000004", completion: "0.00002" },
    supported_parameters: ["max_tokens", "response_format"],
  },
];

function setup() {
  const promptMd = "Inspect and route the scoped Factory work.";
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
    encryptedCredential: encryptSecretValue(apiKey, environment),
    reservedTokens: 6000,
    reservedCostUsd: 0.2,
    maxInputBytes: 49_152,
    maxOutputTokens: 4096,
    deadlineAt: new Date(Date.now() + 15_000).toISOString().replace("Z", "+00:00"),
    parentSessionId: id(1),
    sourceCheckpointRunId: null,
    title: "Frozen task",
    taskPromptMd: "Summarize the exact child progress.",
    allowedDestinationIds: ["child-task"],
    offeredChildren: [],
  };
  const request: ProviderRequest = {
    profile: {
      modelId: issue.model,
      providerRoute: "openrouter",
      encryptedCredential: issue.encryptedCredential,
    },
    messages: [
      { role: "system", content: `Return a JSON foreman plan.\n\n${promptMd}` },
      {
        role: "user",
        content: [
          verifyPromptBoundary(untrustedPromptValue("session.title", issue.title)),
          verifyPromptBoundary(untrustedPromptValue("session.prompt", issue.taskPromptMd)),
          verifyPromptBoundary(
            untrustedPromptValue(
              "foreman.context",
              JSON.stringify({ destinations: issue.allowedDestinationIds, children: [] }),
            ),
          ),
        ].join("\n\n"),
      },
    ],
    toolChoice: "none",
    maxOutputTokens: issue.maxOutputTokens,
    signal: new AbortController().signal,
  };
  // Content bytes plus 16 per message and 256 for the chat template, not JSON escapes.
  const inputBound =
    request.messages.reduce(
      (total, { content }) => total + new TextEncoder().encode(content).byteLength + 16,
      0,
    ) + 256;
  const infer = vi.fn<typeof fetch>();
  const prices = vi.fn<typeof fetch>(async () =>
    Response.json({ data: { id: modelId, endpoints } }),
  );
  const fetcher = vi.fn<typeof fetch>((url, init) =>
    String(url).endsWith("/endpoints") ? prices(url, init) : infer(url, init),
  );
  const decrypt = vi.fn((ciphertext: string) => decryptSecretValue(ciphertext, environment));
  const bind = (issued: unknown = issue) =>
    createOpenRouterForemanProvider({ issued, pin, fetcher, decrypt });
  return { issue, request, inputBound, fetcher, infer, prices, decrypt, bind };
}

function completion(overrides: Record<string, unknown> = {}, content = plan) {
  return Response.json({
    id: providerReceiptId,
    object: "chat.completion",
    model: modelId,
    provider: "Anthropic",
    choices: [
      {
        index: 0,
        finish_reason: "stop",
        message: { role: "assistant", content, refusal: null },
      },
    ],
    usage: { prompt_tokens: 400, completion_tokens: 100, total_tokens: 500, cost: 0.0045 },
    ...overrides,
  });
}

const measured = { inputTokens: 400, outputTokens: 100, costUsd: 0.0045 };
const unknownUsage = { inputTokens: null, outputTokens: null, costUsd: null };

describe("issued foreman OpenRouter transport", () => {
  it("prices the profile model, then posts one capped tool-free chat completion", async () => {
    const { issue, request, inputBound, fetcher, infer, decrypt, bind } = setup();
    infer.mockResolvedValue(completion());
    const invoke = bind();

    await expect(invoke(request)).resolves.toEqual({
      status: "completed",
      output: plan,
      providerReceiptId,
      usage: measured,
    });
    await expect(invoke(request)).resolves.toMatchObject({
      status: "blocked",
      code: "provider_unavailable",
    });
    expect(decrypt.mock.calls).toEqual([[issue.encryptedCredential]]);
    expect(fetcher).toHaveBeenCalledTimes(2);

    const [priceUrl, priceInit] = fetcher.mock.calls[0];
    expect(priceUrl).toBe(`https://openrouter.ai/api/v1/models/${modelId}/endpoints`);
    expect(priceInit).toMatchObject({
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      redirect: "manual",
      cache: "no-store",
    });
    expect(priceInit?.body).toBeUndefined();

    const [url, init] = fetcher.mock.calls[1];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(init).toMatchObject({
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      redirect: "manual",
      cache: "no-store",
    });
    // $0.20 reserve less the worst-case $5/M prompt leaves room for the full output cap.
    expect(inputBound * 5000 + issue.maxOutputTokens * 25_000).toBeLessThan(0.2e9);
    expect(JSON.parse(String(init?.body))).toEqual({
      model: modelId,
      messages: request.messages,
      max_tokens: issue.maxOutputTokens,
      response_format: { type: "json_object" },
      stream: false,
      usage: { include: true },
      provider: {
        require_parameters: true,
        data_collection: "deny",
        max_price: { prompt: 5, completion: 25 },
      },
    });
    expect(init?.body).not.toContain(apiKey);
    expect(init?.body).not.toContain(issue.encryptedCredential);
    expect(init?.body).not.toContain(issue.issueId);
  });

  it("checks the scoped issuance, frozen inputs and requested cap before decrypting", async () => {
    const { issue, request, fetcher, decrypt, bind } = setup();
    const invalid = [
      { ...issue, agentProvider: "codex" },
      { ...issue, workspaceId: id(99) },
      { ...issue, executionGeneration: issue.executionGeneration + 1 },
      { ...issue, promptMd: "Different instructions." },
      { ...issue, model: modelId },
      { ...issue, model: "openrouter/~anthropic/claude-opus-latest" },
      { ...issue, model: "anthropic/claude-opus-5.5" },
      // Well formed, but not a listed foreman model.
      { ...issue, model: "openrouter/moonshotai/kimi-k2.5" },
      { ...issue, reservedTokens: issue.maxOutputTokens - 1 },
    ];
    for (const ticket of invalid) {
      await expect(bind(ticket)(request)).resolves.toMatchObject({
        status: "blocked",
        code: "provider_unavailable",
      });
    }

    const wrongRequest = [
      { ...request, profile: { ...request.profile, providerRoute: "openai" } },
      { ...request, profile: { ...request.profile, modelId: "openrouter/openai/gpt-5.5" } },
      { ...request, profile: { ...request.profile, encryptedCredential: "wrong-key" } },
      { ...request, maxOutputTokens: issue.maxOutputTokens + 1 },
      {
        ...request,
        messages: [request.messages[0], { role: "user", content: "Unpinned context." }],
      },
    ] satisfies ProviderRequest[];
    for (const invalidRequest of wrongRequest) {
      await expect(bind()(invalidRequest)).resolves.toMatchObject({ status: "blocked" });
    }
    expect(decrypt).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("caps output against the reserve at the highest endpoint price", async () => {
    const { issue, request, inputBound, infer, bind } = setup();
    infer.mockResolvedValueOnce(completion());
    const reservedCostUsd = (inputBound * 5000 + 1000.5 * 25_000) / 1e9;
    await expect(bind({ ...issue, reservedCostUsd })(request)).resolves.toMatchObject({
      status: "completed",
    });
    expect(JSON.parse(String(infer.mock.calls[0][1]?.body))).toMatchObject({ max_tokens: 1000 });
  });

  it("caps output against the reserved tokens using the byte bound on input", async () => {
    const { issue, request, inputBound, infer, bind } = setup();
    infer.mockResolvedValueOnce(completion());
    const reservedTokens = inputBound + 200;
    const ticket = { ...issue, reservedTokens, maxOutputTokens: reservedTokens };
    await expect(
      bind(ticket)({ ...request, maxOutputTokens: reservedTokens }),
    ).resolves.toMatchObject({ status: "completed" });
    expect(JSON.parse(String(infer.mock.calls[0][1]?.body))).toMatchObject({ max_tokens: 200 });
  });

  it.each([
    ["too few reserved tokens", (inputBound: number) => ({ reservedTokens: inputBound + 15 })],
    ["too small a spend reserve", () => ({ reservedCostUsd: 0.0001 })],
  ])("stops before paid inference with %s", async (_, reserve) => {
    const { issue, request, inputBound, infer, prices, bind } = setup();
    const ticket = { ...issue, ...reserve(inputBound) };
    const maxOutputTokens = Math.min(ticket.maxOutputTokens, ticket.reservedTokens);
    await expect(
      bind({ ...ticket, maxOutputTokens })({ ...request, maxOutputTokens }),
    ).resolves.toMatchObject({ status: "blocked", code: "budget_exhausted" });
    expect(prices).toHaveBeenCalledOnce();
    expect(infer).not.toHaveBeenCalled();
  });

  it("omits JSON mode when no endpoint supports it and caps routing at the listed prices", async () => {
    const { issue, request, infer, prices, bind } = setup();
    prices.mockResolvedValueOnce(
      Response.json({
        data: {
          endpoints: [
            {
              pricing: { prompt: "0.0000001", completion: "0.0000004" },
              supported_parameters: ["max_tokens"],
            },
          ],
        },
      }),
    );
    infer.mockResolvedValueOnce(completion());
    await expect(bind()(request)).resolves.toMatchObject({ status: "completed" });
    const body = JSON.parse(String(infer.mock.calls[0][1]?.body));
    expect(body).not.toHaveProperty("response_format");
    expect(body.max_tokens).toBe(issue.maxOutputTokens);
    // Without JSON mode the output cap is still a required parameter.
    expect(body.provider).toEqual({
      require_parameters: true,
      data_collection: "deny",
      max_price: { prompt: 0.1, completion: 0.4 },
    });
  });

  it("prices and routes only endpoints that enforce the output cap", async () => {
    const { request, infer, prices, bind } = setup();
    prices.mockResolvedValueOnce(
      Response.json({
        data: {
          endpoints: [
            ...endpoints,
            // Pricier, but it would ignore `max_tokens`: neither priced nor routed to.
            {
              pricing: { prompt: "0.00001", completion: "0.0001" },
              supported_parameters: ["response_format"],
            },
            { pricing: { prompt: "0.00002", completion: "0.0002" } },
          ],
        },
      }),
    );
    infer.mockResolvedValueOnce(completion());
    await expect(bind()(request)).resolves.toMatchObject({ status: "completed" });
    expect(JSON.parse(String(infer.mock.calls[0][1]?.body)).provider).toEqual({
      require_parameters: true,
      data_collection: "deny",
      max_price: { prompt: 5, completion: 25 },
    });
  });

  it("does not infer when no endpoint enforces the output cap", async () => {
    const { request, infer, prices, bind } = setup();
    prices.mockResolvedValueOnce(
      Response.json({
        data: {
          endpoints: [
            {
              pricing: { prompt: "0.000005", completion: "0.000025" },
              supported_parameters: ["response_format", "temperature"],
            },
            { pricing: { prompt: "0.000004", completion: "0.00002" } },
          ],
        },
      }),
    );
    await expect(bind()(request)).resolves.toEqual({
      status: "blocked",
      code: "provider_unavailable",
      usage: unknownUsage,
    });
    expect(prices).toHaveBeenCalledOnce();
    expect(infer).not.toHaveBeenCalled();
  });

  it.each([
    "openrouter/anthropic/claude-opus-5.5",
    "openrouter/openai/gpt-6.3-astra",
    // Any exact OpenRouter model can run; live endpoint pricing caps each attempt.
    "openrouter/moonshotai/kimi-k2.5",
  ])("runs the OpenRouter foreman model %s", async (model) => {
    const { issue, request, infer, prices, bind } = setup();
    const listed = model.replace(/^openrouter\//, "");
    prices.mockResolvedValueOnce(Response.json({ data: { id: listed, endpoints } }));
    infer.mockResolvedValueOnce(completion({ model: listed }));
    const ticket = { ...issue, model };
    await expect(
      bind(ticket)({ ...request, profile: { ...request.profile, modelId: model } }),
    ).resolves.toMatchObject({ status: "completed", usage: measured });
    expect(String(prices.mock.calls[0][0])).toBe(
      `https://openrouter.ai/api/v1/models/${listed}/endpoints`,
    );
    expect(JSON.parse(String(infer.mock.calls[0][1]?.body))).toMatchObject({
      model: listed,
      max_tokens: issue.maxOutputTokens,
    });
  });

  it("rounds a precise published price up, never below, in max_price", async () => {
    const { request, infer, prices, bind } = setup();
    prices.mockResolvedValueOnce(
      Response.json({
        data: {
          endpoints: [
            // 14 significant digits per million: 1.2345678901234 and 2.00000000000010.
            {
              pricing: { prompt: "0.0000012345678901234", completion: "0.00000200000000000010" },
              supported_parameters: ["max_tokens"],
            },
          ],
        },
      }),
    );
    infer.mockResolvedValueOnce(completion());
    await expect(bind()(request)).resolves.toMatchObject({ status: "completed" });
    const { max_price } = JSON.parse(String(infer.mock.calls[0][1]?.body)).provider;
    expect(max_price).toEqual({ prompt: 1.23456789013, completion: 2.00000000001 });
    expect(max_price.prompt).toBeGreaterThan(1.2345678901234);
    expect(max_price.completion).toBeGreaterThan(2.0000000000001);
  });

  it.each([
    ["missing prices", { data: { endpoints: [] } }],
    [
      "a negative router price",
      {
        data: {
          endpoints: [
            { pricing: { prompt: "-1", completion: "-1" }, supported_parameters: ["max_tokens"] },
          ],
        },
      },
    ],
    ["a malformed envelope", { endpoints }],
  ])("does not infer with %s", async (_, priced) => {
    const { request, infer, prices, bind } = setup();
    prices.mockResolvedValueOnce(Response.json(priced));
    await expect(bind()(request)).resolves.toMatchObject({
      status: "blocked",
      code: "provider_unavailable",
    });
    expect(infer).not.toHaveBeenCalled();
  });

  it("keeps other providers' keys off the OpenRouter connection", async () => {
    const { request, fetcher, decrypt, bind } = setup();
    for (const secret of ["sk-proj-unrelated_openai_key_fixture", "sk-ant-unrelated-key-fixture"]) {
      decrypt.mockReturnValueOnce(secret);
      await expect(bind()(request)).resolves.toMatchObject({ status: "blocked" });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("keeps an unreported cost unavailable instead of zero", async () => {
    const { request, infer, bind } = setup();
    infer.mockResolvedValueOnce(
      completion({ usage: { prompt_tokens: 400, completion_tokens: 100, total_tokens: 500 } }),
    );
    await expect(bind()(request)).resolves.toMatchObject({
      status: "completed",
      usage: { inputTokens: 400, outputTokens: 100, costUsd: null },
    });
  });

  it("reports measured usage but discards output beyond the issued bounds", async () => {
    const { request, inputBound, infer, bind } = setup();
    const overInput = { prompt_tokens: inputBound + 1, completion_tokens: 1 };
    infer.mockResolvedValueOnce(
      completion({ usage: { ...overInput, total_tokens: inputBound + 2, cost: 0.01 } }),
    );
    await expect(bind()(request)).resolves.toEqual({
      status: "blocked",
      code: "budget_exhausted",
      usage: { inputTokens: inputBound + 1, outputTokens: 1, costUsd: 0.01 },
      providerReceiptId,
    });
  });

  it.each([
    [
      "a truncated completion",
      { choices: [{ finish_reason: "length", message: { role: "assistant", content: plan } }] },
    ],
    [
      "a refusal",
      {
        choices: [
          { finish_reason: "stop", message: { role: "assistant", content: plan, refusal: "No." } },
        ],
      },
    ],
    [
      "a tool call",
      {
        choices: [
          {
            finish_reason: "stop",
            message: { role: "assistant", content: plan, tool_calls: [{ id: "call" }] },
          },
        ],
      },
    ],
    [
      "two choices",
      {
        choices: [
          { finish_reason: "stop", message: { role: "assistant", content: plan } },
          { finish_reason: "stop", message: { role: "assistant", content: plan } },
        ],
      },
    ],
  ])("blocks %s while preserving attributable usage", async (_, overrides) => {
    const { request, infer, bind } = setup();
    infer.mockResolvedValueOnce(completion(overrides));
    await expect(bind()(request)).resolves.toEqual({
      status: "blocked",
      code: "provider_unavailable",
      usage: measured,
      providerReceiptId,
    });
  });

  it("accepts the canonical slug OpenRouter lists for the requested model", async () => {
    const { request, infer, prices, bind } = setup();
    const canonical = "anthropic/claude-5.5-opus-20261101";
    prices.mockResolvedValueOnce(
      Response.json({ data: { id: modelId, canonical_slug: canonical, endpoints } }),
    );
    infer.mockResolvedValueOnce(completion({ model: canonical }));
    await expect(bind()(request)).resolves.toEqual({
      status: "completed",
      output: plan,
      providerReceiptId,
      usage: measured,
    });
  });

  it("refuses a different model's answer but keeps its paid usage and receipt", async () => {
    const { request, infer, bind } = setup();
    infer.mockResolvedValueOnce(completion({ model: "openai/gpt-5.5" }));
    await expect(bind()(request)).resolves.toEqual({
      status: "blocked",
      code: "provider_unavailable",
      usage: measured,
      providerReceiptId,
    });
  });

  it("discards an unsafe receipt without attributing usage", async () => {
    const { request, infer, bind } = setup();
    infer.mockResolvedValueOnce(completion({ id: `gen-${apiKey}` }));
    await expect(bind()(request)).resolves.toEqual({
      status: "blocked",
      code: "provider_unavailable",
      usage: unknownUsage,
    });
  });

  it.each([
    ["a json fence", `\`\`\`json\n${plan}\n\`\`\``],
    ["a bare fence with padding", `  \`\`\`\n${plan}\n\`\`\`\n`],
  ])("unwraps an answer in %s", async (_, content) => {
    const { request, infer, bind } = setup();
    infer.mockResolvedValueOnce(completion({}, content));
    await expect(bind()(request)).resolves.toMatchObject({ status: "completed", output: plan });
  });

  it("does not unwrap prose around a fence", async () => {
    const { request, infer, bind } = setup();
    infer.mockResolvedValueOnce(completion({}, `Here is the plan:\n\`\`\`json\n${plan}\n\`\`\``));
    await expect(bind()(request)).resolves.toMatchObject({
      status: "blocked",
      code: "provider_unavailable",
      usage: measured,
    });
  });

  it("discards escaped known credentials from the provider transcript", async () => {
    const { request, infer, bind } = setup();
    infer.mockResolvedValueOnce(completion({}, `{"result":"${apiKey.replace("s", "\\u0073")}"}`));
    await expect(bind()(request)).resolves.toEqual({
      status: "blocked",
      code: "provider_unavailable",
      usage: measured,
      providerReceiptId,
    });
  });

  it("settles an aborted stalled price lookup once without retrying", async () => {
    const { request, fetcher, infer, prices, bind } = setup();
    const cancel = new AbortController();
    prices.mockReturnValueOnce(new Promise(() => {}));
    const invoke = bind();

    const running = invoke({ ...request, signal: cancel.signal });
    await vi.waitFor(() => expect(prices).toHaveBeenCalledOnce());
    cancel.abort();
    await expect(running).resolves.toEqual({
      status: "blocked",
      code: "timeout",
      usage: unknownUsage,
    });
    await expect(invoke(request)).resolves.toMatchObject({ status: "blocked" });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(infer).not.toHaveBeenCalled();
  });

  it("returns a generic status when the upstream error includes its credential", async () => {
    const { request, infer, bind } = setup();
    infer.mockRejectedValueOnce(new Error(`Upstream error: ${apiKey}`));
    await expect(bind()(request)).resolves.toEqual({
      status: "blocked",
      code: "provider_unavailable",
      usage: unknownUsage,
    });
  });
});
