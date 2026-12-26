import { Sandbox } from "@vercel/sandbox";
import { describe, expect, it } from "vitest";

import { formatVercelSandboxError } from "./errors";

const NON_JSON_BODY = "1x";
const V110_PARSE_MESSAGE =
  "Can't parse JSON: SyntaxError: Unexpected non-whitespace character after JSON at position 1 (line 1 column 2)";

describe("Vercel Sandbox response parsing", () => {
  it("accepts a v2 list response and still reports a non-JSON body with its text", async () => {
    const requests: Array<{ method: string; url: string }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      requests.push({ method, url });
      if (url.includes("non-json")) {
        const response = new Response(NON_JSON_BODY, { status: 200 });
        Object.defineProperty(response, "url", { value: url });
        Object.defineProperty(response, "method", { value: method });
        return response;
      }
      const response = new Response(
        JSON.stringify({ pagination: { count: 0, next: null }, sandboxes: [] }),
        { headers: { "content-type": "application/json" }, status: 200 },
      );
      Object.defineProperty(response, "url", { value: url });
      return response;
    };
    const credentials = {
      fetch: fetchImpl,
      limit: 1,
      projectId: "prj_test",
      teamId: "team_test",
      token: "vca_testtoken",
    };

    const listed = await Sandbox.list(credentials);

    expect(listed.sandboxes).toEqual([]);
    expect(requests[0]?.url).toContain("/v2/sandboxes");
    expect(requests[0]?.url).not.toContain("/v1/sandboxes");
    expect(requests[0]?.method).toBe("GET");

    const nonJsonFetch: typeof fetch = async (input, init) => {
      const url = `${input instanceof Request ? input.url : input.toString()}&non-json=1`;
      return fetchImpl(url, init);
    };
    const failure = await Sandbox.list({ ...credentials, fetch: nonJsonFetch }).then(
      () => {
        throw new Error("Expected the v2 client to reject a non-JSON body.");
      },
      (error: unknown) => error,
    );

    expect(failure).toMatchObject({
      message: V110_PARSE_MESSAGE,
      text: NON_JSON_BODY,
    });
    const formatted = formatVercelSandboxError(failure);
    expect(formatted).toContain(`body: ${NON_JSON_BODY}`);
    expect(formatted).toContain("GET");
    expect(formatted).toContain("/v2/sandboxes");
  });
});
