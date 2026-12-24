import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseServerClient: vi.fn(),
  enforceRateLimit: vi.fn(),
  getSupabaseUserOrNull: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({ enforceRateLimit: mocked.enforceRateLimit }));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocked.getSupabaseUserOrNull }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));

import { DELETE, PUT } from "./route";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const PINNED_AT = "2026-12-23T10:00:00.000Z";

const request = (method: string) =>
  new Request(`http://localhost/api/sessions/${SESSION_ID}/pin`, { method });
const context = (sessionId = SESSION_ID) => ({ params: Promise.resolve({ sessionId }) });

function supabaseMock(
  opts: {
    row?: { id: string; workspace_id: string } | null;
    rpc?: { data: unknown; error: { code?: string; message: string } | null };
  } = {},
) {
  const rpc = vi.fn(async (_name: string, args: { p_pinned: boolean }) =>
    opts.rpc
      ? opts.rpc
      : {
          data: { pinnedAt: args.p_pinned ? PINNED_AT : null, sessionId: SESSION_ID },
          error: null,
        },
  );
  return {
    from: (table: string) => {
      expect(table).toBe("sessions");
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data:
                opts.row === undefined ? { id: SESSION_ID, workspace_id: WORKSPACE_ID } : opts.row,
              error: null,
            }),
          }),
        }),
      };
    },
    rpc,
  };
}

describe("/api/sessions/[sessionId]/pin", () => {
  let supabase: ReturnType<typeof supabaseMock>;
  beforeEach(() => {
    vi.clearAllMocks();
    supabase = supabaseMock();
    mocked.createSupabaseServerClient.mockImplementation(async () => supabase);
    mocked.getSupabaseUserOrNull.mockResolvedValue({ id: "user-1" });
    mocked.enforceRateLimit.mockResolvedValue({ response: null, result: {} });
  });

  it("pins through set_session_pin and answers pinnedAt without caching", async () => {
    const response = await PUT(request("PUT"), context());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({ pinnedAt: PINNED_AT, sessionId: SESSION_ID });
    expect(supabase.rpc).toHaveBeenCalledWith("set_session_pin", {
      p_pinned: true,
      p_session_id: SESSION_ID,
    });
    expect(mocked.enforceRateLimit).toHaveBeenCalledWith("phaseAction", `${WORKSPACE_ID}:user-1`);
  });

  it("unpins", async () => {
    const response = await DELETE(request("DELETE"), context());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ pinnedAt: null, sessionId: SESSION_ID });
    expect(supabase.rpc).toHaveBeenCalledWith("set_session_pin", {
      p_pinned: false,
      p_session_id: SESSION_ID,
    });
  });

  it("answers 404 for an id that is not a UUID, before any read", async () => {
    const response = await PUT(request("PUT"), context("not-a-uuid"));
    expect(response.status).toBe(404);
    expect(mocked.createSupabaseServerClient).not.toHaveBeenCalled();
  });

  it("answers 401 when signed out", async () => {
    mocked.getSupabaseUserOrNull.mockResolvedValue(null);
    const response = await PUT(request("PUT"), context());
    expect(response.status).toBe(401);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("answers 404 for a session the member cannot read", async () => {
    supabase = supabaseMock({ row: null });
    const response = await PUT(request("PUT"), context());
    expect(response.status).toBe(404);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("answers 404 when the RPC refuses the session", async () => {
    supabase = supabaseMock({ rpc: { data: null, error: { code: "P0002", message: "nope" } } });
    const response = await PUT(request("PUT"), context());
    expect(response.status).toBe(404);
  });

  it("answers 409 pin_limit when the member already has 50 live pins", async () => {
    supabase = supabaseMock({ rpc: { data: null, error: { code: "PT409", message: "cap" } } });
    const response = await PUT(request("PUT"), context());
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      code: "pin_limit",
      error: "You can pin up to 50 sessions. Unpin one first.",
    });
  });

  it("answers 500 for an invalid RPC answer", async () => {
    supabase = supabaseMock({ rpc: { data: { sessionId: "x" }, error: null } });
    const response = await PUT(request("PUT"), context());
    expect(response.status).toBe(500);
  });

  it("returns the rate limiter's response", async () => {
    mocked.enforceRateLimit.mockResolvedValue({
      response: NextResponse.json({ error: "Too many requests" }, { status: 429 }),
    });
    const response = await DELETE(request("DELETE"), context());
    expect(response.status).toBe(429);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });
});
