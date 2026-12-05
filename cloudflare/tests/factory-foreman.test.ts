import { afterEach, expect, it, vi } from "vitest";

import { createOpenAiReadOnlyInference } from "@/lib/factory-workflows/foreman-openai";

// Exact review and the foreman run this inference on the worker. It used
// `redirect: "error"`, which workerd rejects while building the request.
const apiKey = "sk-proj-foreman_minted_key_fixture_only";
const model = "gpt-5.4-mini-2026-03-17";
const output = JSON.stringify({ version: 1, commands: [] });
const requests: Request[] = [];

/** Build a real Request, as the runtime's fetch does, so workerd validates its options. */
function stubOpenAi(respond: (request: Request) => Response) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push(request);
      return respond(request);
    }),
  );
}

afterEach(() => {
  requests.length = 0;
  vi.unstubAllGlobals();
});

const infer = () =>
  createOpenAiReadOnlyInference({
    permit: {
      model,
      encryptedCredential: "synthetic-encrypted-credential",
      reservedTokens: 6000,
      reservedCostUsd: 0.2,
      maxInputBytes: 49_152,
      maxOutputTokens: 4096,
      deadlineAt: new Date(Date.now() + 15_000).toISOString(),
    },
    decrypt: () => apiKey,
  })({
    messages: [
      { role: "system", content: "Return a JSON plan." },
      { role: "user", content: "Summarize the exact child progress." },
    ],
    maxOutputTokens: 4096,
    signal: new AbortController().signal,
  });
const inputTokens = { object: "response.input_tokens", input_tokens: 400 };

it("counts tokens and sends one bounded inference in workerd", async () => {
  stubOpenAi((request) =>
    Response.json(
      request.url.endsWith("/input_tokens")
        ? inputTokens
        : {
            object: "response",
            id: "resp_native_foreman",
            model,
            status: "completed",
            output: [
              {
                type: "message",
                role: "assistant",
                status: "completed",
                content: [{ type: "output_text", text: output, annotations: [] }],
              },
            ],
            usage: { input_tokens: 400, output_tokens: 100, total_tokens: 500 },
          },
    ),
  );
  expect(await infer()).toMatchObject({
    status: "completed",
    output,
    providerReceiptId: "resp_native_foreman",
  });
  expect(requests.map(({ url, redirect }) => ({ url, redirect }))).toEqual([
    { url: "https://api.openai.com/v1/responses/input_tokens", redirect: "manual" },
    { url: "https://api.openai.com/v1/responses", redirect: "manual" },
  ]);
  expect(requests[1]?.headers.get("Authorization")).toBe(`Bearer ${apiKey}`);
});

it("blocks a redirected token count in workerd before starting inference", async () => {
  stubOpenAi(
    () =>
      new Response(JSON.stringify(inputTokens), {
        status: 307,
        headers: {
          "Content-Type": "application/json",
          Location: "https://example.test/v1/responses/input_tokens",
        },
      }),
  );
  expect(await infer()).toMatchObject({ status: "blocked", code: "provider_unavailable" });
  expect(requests).toHaveLength(1);
});
