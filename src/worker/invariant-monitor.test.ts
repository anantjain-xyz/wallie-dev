import { afterEach, describe, expect, it, vi } from "vitest";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";

import { monitorRuntimeInvariants } from "./invariant-monitor";

function adminReturning(result: { data: unknown; error: { message: string } | null }) {
  const abortSignal = vi.fn().mockResolvedValue(result);
  const rpc = vi.fn().mockReturnValue({ abortSignal });
  return { admin: { rpc } as unknown as SupabaseClient<Database>, rpc, abortSignal };
}

function violation(index: number) {
  return {
    check_name: "ReviewHasArtifact",
    entity_id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    detail: { sessionId: `session-${index}` },
    first_seen_at: "2026-12-09T00:00:00.000Z",
  };
}

describe("monitorRuntimeInvariants", () => {
  afterEach(() => vi.restoreAllMocks());

  it("logs one structured line per new violation", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { admin, rpc, abortSignal } = adminReturning({
      data: [violation(1), violation(2)],
      error: null,
    });

    await expect(monitorRuntimeInvariants(admin)).resolves.toEqual({ newViolations: 2 });

    expect(rpc).toHaveBeenCalledWith("record_runtime_invariant_violations");
    expect(abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
    expect(errors).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(errors.mock.calls[0]?.[0]))).toEqual({
      event: "invariant_violation",
      check: "ReviewHasArtifact",
      entityId: "00000000-0000-4000-8000-000000000001",
      firstSeenAt: "2026-12-09T00:00:00.000Z",
      detail: { sessionId: "session-1" },
    });
  });

  it("logs nothing when no violation is new", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { admin } = adminReturning({ data: [], error: null });

    await expect(monitorRuntimeInvariants(admin)).resolves.toEqual({ newViolations: 0 });
    expect(errors).not.toHaveBeenCalled();
  });

  it("bounds the lines logged for a large first pass", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const rows = Array.from({ length: 103 }, (_, index) => violation(index));
    const { admin } = adminReturning({ data: rows, error: null });

    await expect(monitorRuntimeInvariants(admin)).resolves.toEqual({ newViolations: 103 });
    expect(errors).toHaveBeenCalledTimes(101);
    expect(JSON.parse(String(errors.mock.calls[100]?.[0]))).toEqual({
      event: "invariant_violation_overflow",
      logged: 100,
      unlogged: 3,
    });
  });

  it("throws when the RPC fails", async () => {
    const { admin } = adminReturning({ data: null, error: { message: "permission denied" } });

    await expect(monitorRuntimeInvariants(admin)).rejects.toThrow(
      "Runtime invariant monitor failed: permission denied",
    );
  });

  it("throws on malformed rows instead of logging them", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { admin } = adminReturning({ data: [{ check_name: 1 }], error: null });

    await expect(monitorRuntimeInvariants(admin)).rejects.toThrow("malformed rows");
    expect(errors).not.toHaveBeenCalled();
  });
});
