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
});
