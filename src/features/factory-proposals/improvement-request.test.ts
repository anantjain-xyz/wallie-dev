import { afterEach, expect, it, vi } from "vitest";

import { ImprovementRequestStalled, postImprovementCommand } from "./improvement-request";

afterEach(() => vi.unstubAllGlobals());

it("gives up on a stalled request so the dialog can recover", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_: string, init: RequestInit) =>
        new Promise((_resolve, reject) =>
          init.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
        ),
    ),
  );
  await expect(postImprovementCommand("/api/x", {}, 10)).rejects.toBeInstanceOf(
    ImprovementRequestStalled,
  );
});

it("returns the status and body of a completed request", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ error: "No" }, { status: 409 })),
  );
  await expect(postImprovementCommand("/api/x", {})).resolves.toEqual({
    status: 409,
    ok: false,
    body: { error: "No" },
  });
});
