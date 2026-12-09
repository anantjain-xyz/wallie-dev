import { describe, expect, it } from "vitest";

import { redactedLogError } from "./log-error";

describe("redactedLogError", () => {
  it("keeps the error name and message", () => {
    expect(redactedLogError(new TypeError("Workflow delivery is unconfirmed."))).toBe(
      "TypeError: Workflow delivery is unconfirmed.",
    );
  });

  it("redacts credentials and never includes the stack or response body", () => {
    const secret = "ghs_0123456789abcdefghijklmnopqrstuvwxyzAB";
    const error = Object.assign(
      new Error(`request failed: Authorization: Bearer ${secret} https://x:${secret}@github.com`),
      { response: { data: { body: "private response body" } } },
    );
    error.stack = `private stack ${secret}`;

    const logged = redactedLogError(error);

    expect(logged).not.toContain(secret);
    expect(logged).not.toMatch(/private stack|private response body/);
    expect(logged).toContain("request failed");
  });

  it("bounds long messages and summarizes non-error values", () => {
    expect(redactedLogError(new Error("x".repeat(2_000)))).toHaveLength(500);
    expect(redactedLogError({ token: "secret" })).toBe("Non-error value thrown");
    expect(redactedLogError("plain failure")).toBe("plain failure");
  });

  it("uses the message of a plain database error object without its other fields", () => {
    expect(
      redactedLogError({ message: "statement timeout", details: "private row", code: "57014" }),
    ).toBe("statement timeout");
  });

  it("appends redacted causes so a fixed wrapper keeps its underlying reason", () => {
    const secret = "ghs_0123456789abcdefghijklmnopqrstuvwxyzAB";
    const error = new Error("Could not inspect interrupted attempt.", {
      cause: new Error("fetch failed", {
        cause: { message: `connection reset; Authorization: Bearer ${secret}` },
      }),
    });

    const logged = redactedLogError(error);

    expect(logged).toMatch(
      /^Error: Could not inspect interrupted attempt\. <- caused by: Error: fetch failed <- caused by: connection reset; Authorization: Bearer /,
    );
    expect(logged).not.toContain(secret);
  });

  it("stops at a cause it cannot describe", () => {
    expect(redactedLogError(new Error("outer", { cause: 42 }))).toBe("Error: outer");
  });
});
