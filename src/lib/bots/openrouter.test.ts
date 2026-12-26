import { describe, expect, it } from "vitest";

import {
  addBotCost,
  addBotUsage,
  requestBotCompletion,
  unavailableBotUsage,
  type BotChatMessage,
} from "./openrouter";

describe("addBotUsage", () => {
  it("sums costs without float noise", () => {
    expect(0.0000001 + 0.0007103).toBe(0.0007103999999999999);
    expect(addBotCost(0.0000001, 0.0007103)).toBe(0.0007104);
    expect(String(addBotCost(0.1, 0.2))).toBe("0.3");
    const total = [0.0000001, 0.0007103, 0.000123456789].reduce<number | null>(
      (sum, cost) => addBotCost(sum, cost),
      0,
    );
    expect(String(total)).toBe("0.000833856789");
    expect(addBotCost(0.0000000000004, 0)).toBe(0);
    expect(addBotCost(0, 0)).toBe(0);
  });

  it("keeps unknown cost and tokens unknown, never zero", () => {
    expect(addBotCost(null, 0.5)).toBeNull();
    expect(addBotCost(0.5, null)).toBeNull();
    expect(
      addBotUsage(
        { inputTokens: 10, outputTokens: 2, costUsd: 0.0000001 },
        { inputTokens: null, outputTokens: 3, costUsd: 0.0007103 },
      ),
    ).toEqual({ inputTokens: null, outputTokens: 5, costUsd: 0.0007104 });
    expect(
      addBotUsage(unavailableBotUsage, { inputTokens: 1, outputTokens: 1, costUsd: 1 }),
    ).toEqual(unavailableBotUsage);
  });

  it("falls back to a plain sum beyond the exact range", () => {
    expect(addBotCost(1e6, 1e6)).toBe(2e6);
  });
});

describe("requestBotCompletion prompt caching", () => {
  const image = {
    type: "image_url" as const,
    image_url: { url: "data:image/png;base64,AA==" },
  };
  const mark = { type: "ephemeral" };
  const conversation: BotChatMessage[] = [
    { role: "system", content: "Rules.\n\nFacts.", fixedChars: 6 },
    { role: "user", content: "Hi" },
    { role: "system", content: "Reminder." },
  ];

  async function sent(options: {
    model: string;
    messages?: BotChatMessage[];
    cacheKey?: string;
    toolChoice?: "auto" | "none";
  }) {
    let body = "";
    await requestBotCompletion({
      apiKey: "sk-or-v1-synthetic",
      messages: conversation,
      tools: [{ type: "function", function: { name: "look", description: "", parameters: {} } }],
      toolChoice: "auto",
      maxTokens: 40,
      maxResponseBytes: 1024,
      signal: AbortSignal.timeout(5_000),
      fetcher: async (_input, init) => {
        body = String(init?.body);
        return Response.json({});
      },
      ...options,
    });
    return body;
  }
  const parsed = async (options: Parameters<typeof sent>[0]) =>
    JSON.parse(await sent(options)) as { messages: unknown[]; session_id?: string };

  it("marks the fixed rules, the system message and the newest member message", async () => {
    const body = await parsed({ model: "anthropic/test", cacheKey: "bot" });
    expect(body.session_id).toBe("bot");
    expect(body.messages).toEqual([
      {
        role: "system",
        content: [
          { type: "text", text: "Rules.", cache_control: mark },
          { type: "text", text: "\n\nFacts.", cache_control: mark },
        ],
      },
      { role: "user", content: [{ type: "text", text: "Hi", cache_control: mark }] },
      { role: "system", content: "Reminder." },
    ]);
  });

  it("does not pay to cache a conversation no later call can read", async () => {
    const { messages } = await parsed({
      model: "anthropic/test",
      cacheKey: "bot",
      toolChoice: "none",
    });
    expect(JSON.stringify(messages[0]).match(/cache_control/g)).toHaveLength(2);
    expect(messages[1]).toEqual({ role: "user", content: "Hi" });
  });

  it("never marks blank text or an image, which the provider refuses", async () => {
    const message = (content: string | Array<typeof image | { type: "text"; text: string }>) =>
      parsed({
        model: "anthropic/test",
        cacheKey: "bot",
        messages: [{ role: "user", content }],
      });
    expect((await message(" ")).messages).toEqual([{ role: "user", content: " " }]);
    expect((await message([{ type: "text", text: "" }, image])).messages).toEqual([
      { role: "user", content: [{ type: "text", text: "" }, image] },
    ]);
    expect((await message([{ type: "text", text: "Look" }, image])).messages).toEqual([
      { role: "user", content: [{ type: "text", text: "Look", cache_control: mark }, image] },
    ]);
  });

  it("sends other models, and calls without a cache key, exactly the plain request", async () => {
    const plain = (model: string) =>
      JSON.stringify({
        model,
        messages: conversation.map(({ role, content }) => ({ role, content })),
        tools: [{ type: "function", function: { name: "look", description: "", parameters: {} } }],
        tool_choice: "auto",
        max_tokens: 40,
        stream: false,
        usage: { include: true },
        provider: { require_parameters: true, data_collection: "deny" },
      });
    expect(await sent({ model: "openai/test", cacheKey: "bot" })).toBe(plain("openai/test"));
    expect(await sent({ model: "anthropic/test" })).toBe(plain("anthropic/test"));
  });
});
