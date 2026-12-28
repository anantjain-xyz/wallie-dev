import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  createSupabaseServerClient: vi.fn(),
  enforceRateLimit: vi.fn(),
  getSupabaseUserOrNull: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({ enforceRateLimit: mocked.enforceRateLimit }));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocked.getSupabaseUserOrNull }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));

import { POST } from "./route";

const artifactId = "57100000-0000-4000-8000-000000000009";
const context = { params: Promise.resolve({ sessionId: "51000000-0000-4000-8000-000000000001" }) };
const request = (body: unknown = { artifactId }) =>
  new Request("http://localhost", { method: "POST", body: JSON.stringify(body) });

function serverClient(
  options: { session?: unknown; member?: unknown; memberError?: unknown } = {},
) {
  const filters: Array<[string, string, unknown]> = [];
  return {
    filters,
    from: (table: string) => {
      const builder = {
        select: () => builder,
        eq: (column: string, value: unknown) => {
          filters.push([table, column, value]);
          return builder;
        },
        maybeSingle: async () =>
          table === "sessions"
            ? {
                data:
                  options.session === undefined
                    ? { id: "51000000-0000-4000-8000-000000000001", workspace_id: "workspace-1" }
                    : options.session,
                error: null,
              }
            : {
                data: options.member === undefined ? { id: "member-1" } : options.member,
                error: options.memberError ?? null,
              },
      };
      return builder;
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocked.getSupabaseUserOrNull.mockResolvedValue({ id: "user-1" });
  mocked.enforceRateLimit.mockResolvedValue({ response: null });
  mocked.createSupabaseServerClient.mockResolvedValue(serverClient());
  mocked.createSupabaseAdminClient.mockReturnValue({ rpc: mocked.rpc });
  mocked.rpc.mockResolvedValue({ data: "released", error: null });
});

describe("POST /api/sessions/[sessionId]/review-hold", () => {
  it("releases the held artifact as the caller's active human membership", async () => {
    const client = serverClient();
    mocked.createSupabaseServerClient.mockResolvedValue(client);
    const response = await POST(request(), context);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ outcome: "released" });
    expect(mocked.rpc).toHaveBeenCalledExactlyOnceWith("release_session_review_hold", {
      p_session_id: "51000000-0000-4000-8000-000000000001",
      p_workspace_id: "workspace-1",
      p_artifact_id: artifactId,
      p_member_id: "member-1",
    });
    expect(client.filters).toEqual(
      expect.arrayContaining([
        ["workspace_members", "user_id", "user-1"],
        ["workspace_members", "kind", "human"],
        ["workspace_members", "is_active", true],
      ]),
    );
  });

  it("requires a signed-in user and a valid artifact", async () => {
    mocked.getSupabaseUserOrNull.mockResolvedValueOnce(null);
    expect((await POST(request(), context)).status).toBe(401);
    expect((await POST(request({ artifactId: "nope" }), context)).status).toBe(400);
    expect((await POST(request({ artifactId, extra: 1 }), context)).status).toBe(400);
    expect(mocked.rpc).not.toHaveBeenCalled();
  });

  it("hides sessions the caller cannot read and refuses non-members", async () => {
    mocked.createSupabaseServerClient.mockResolvedValueOnce(serverClient({ session: null }));
    expect((await POST(request(), context)).status).toBe(404);
    mocked.createSupabaseServerClient.mockResolvedValueOnce(serverClient({ member: null }));
    expect((await POST(request(), context)).status).toBe(403);
    expect(mocked.rpc).not.toHaveBeenCalled();
  });

  it("returns the rate limiter's response", async () => {
    const limited = new Response(null, { status: 429 });
    mocked.enforceRateLimit.mockResolvedValueOnce({ response: limited });
    expect(await POST(request(), context)).toBe(limited);
    expect(mocked.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["forbidden", 403],
    ["not_held", 409],
  ])("maps %s to %s", async (outcome, status) => {
    mocked.rpc.mockResolvedValueOnce({ data: outcome, error: null });
    expect((await POST(request(), context)).status).toBe(status);
  });

  it("does not leak RPC errors", async () => {
    mocked.rpc.mockResolvedValueOnce({ data: null, error: { message: "secret detail" } });
    const response = await POST(request(), context);
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("secret detail");
  });
});
