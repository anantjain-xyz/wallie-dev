import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/sandbox/bounded-text-file", () => ({ readSandboxBoundedTextFile: vi.fn() }));

import { readSandboxBoundedTextFile } from "@/lib/sandbox/bounded-text-file";

import {
  parseReviewDispositions,
  reviewDispositionsPath,
  stageReviewDispositions,
} from "./review-dispositions";

const keys = new Set(["t1", "t2", "t3"]);

describe("review thread dispositions", () => {
  it("uses an attempt-specific path outside the checkout", () => {
    expect(reviewDispositionsPath("run-1")).toBe("/tmp/wallie-review-dispositions-run-1.json");
    expect(() => reviewDispositionsPath("../x")).toThrow();
  });

  it("keeps valid entries for the repair's own keys, first entry per key", () => {
    expect(
      parseReviewDispositions(
        JSON.stringify({
          threads: [
            { key: "t1", disposition: "fixed" },
            { key: "t1", disposition: "declined", reason: "second entry ignored" },
            { key: "t2", disposition: "declined", reason: "  Not\n applicable‮ here. " },
            { key: "t3", disposition: "declined", reason: "   " },
            { key: "t9", disposition: "fixed" },
            { key: "t3", disposition: "maybe" },
            "junk",
          ],
        }),
        keys,
      ),
    ).toEqual([
      { key: "t1", disposition: "fixed" },
      { key: "t2", disposition: "declined", reason: "Not applicable here." },
    ]);
  });

  it("accepts a bare list, bounds and redacts reasons", () => {
    const parsed = parseReviewDispositions(
      JSON.stringify([
        { key: "t1", disposition: "declined", reason: `password=hunter2 ${"x".repeat(900)}` },
      ]),
      keys,
      ["hunter2"],
    );
    expect(parsed?.[0]).toMatchObject({ key: "t1", disposition: "declined" });
    const reason = (parsed?.[0] as { reason: string }).reason;
    expect(reason).not.toContain("hunter2");
    expect(Array.from(reason).length).toBeLessThanOrEqual(500);
  });

  it("rejects text that is not the expected JSON shape", () => {
    expect(parseReviewDispositions("not json", keys)).toBeNull();
    expect(parseReviewDispositions(JSON.stringify({ threads: "x" }), keys)).toBeNull();
  });

  it("records an empty report for a missing or malformed one and a valid one as written", async () => {
    const rpc = vi.fn(async (_name: string, args: { p_dispositions: unknown[] }) => ({
      data: args.p_dispositions.length,
      error: null,
    }));
    const input = {
      admin: { rpc } as never,
      sandbox: {} as never,
      repairId: "repair-1",
      runId: "run-1",
      keys: ["t1"],
      secrets: [],
    };
    vi.mocked(readSandboxBoundedTextFile).mockResolvedValueOnce(null);
    await expect(stageReviewDispositions(input)).resolves.toBe(0);
    vi.mocked(readSandboxBoundedTextFile).mockResolvedValueOnce("{}");
    await expect(stageReviewDispositions(input)).resolves.toBe(0);
    // Each attempt reports, so an earlier attempt's report never outlives it.
    expect(rpc).toHaveBeenCalledTimes(2);
    for (const call of rpc.mock.calls) {
      expect(call).toEqual([
        "record_session_review_repair_dispositions",
        { p_repair_id: "repair-1", p_run_id: "run-1", p_dispositions: [] },
      ]);
    }
    vi.mocked(readSandboxBoundedTextFile).mockResolvedValueOnce(
      JSON.stringify({ threads: [{ key: "t1", disposition: "fixed" }] }),
    );
    await expect(stageReviewDispositions(input)).resolves.toBe(1);
    expect(rpc).toHaveBeenLastCalledWith("record_session_review_repair_dispositions", {
      p_repair_id: "repair-1",
      p_run_id: "run-1",
      p_dispositions: [{ key: "t1", disposition: "fixed" }],
    });
    expect(readSandboxBoundedTextFile).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: "/tmp/wallie-review-dispositions-run-1.json" }),
    );
  });
});
