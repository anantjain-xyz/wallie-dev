import { afterEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseServerClient: vi.fn(),
  getSupabaseUserOrNull: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@/lib/supabase/auth", () => ({
  getSupabaseUserOrNull: mocked.getSupabaseUserOrNull,
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));

import { GET } from "./route";

function previewRequest(query: string) {
  return new Request(`http://localhost/api/workspaces/slug-preview${query}`);
}

describe("GET /api/workspaces/slug-preview", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  function signedIn() {
    mocked.createSupabaseServerClient.mockResolvedValue({ rpc: mocked.rpc });
    mocked.getSupabaseUserOrNull.mockResolvedValue({ id: "user-1" });
  }

  it("returns the address the signed-in user's create would allocate", async () => {
    signedIn();
    mocked.rpc.mockResolvedValue({ data: "wallie-1", error: null });

    const response = await GET(previewRequest("?slug=wallie"));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({ requested: "wallie", resolved: "wallie-1" });
    expect(mocked.rpc).toHaveBeenCalledWith("preview_workspace_slug", {
      requested_slug: "wallie",
    });
  });

  it.each([
    ["a missing slug", ""],
    ["an empty slug", "?slug="],
    ["uppercase letters", "?slug=Wallie"],
    ["a double hyphen", "?slug=wallie--team"],
    ["more than 63 characters", `?slug=${"a".repeat(64)}`],
  ])("rejects %s without calling the database", async (_label, query) => {
    signedIn();

    const response = await GET(previewRequest(query));

    expect(response.status).toBe(400);
    expect(mocked.rpc).not.toHaveBeenCalled();
  });

  it("requires a signed-in user", async () => {
    mocked.createSupabaseServerClient.mockResolvedValue({ rpc: mocked.rpc });
    mocked.getSupabaseUserOrNull.mockResolvedValue(null);

    const response = await GET(previewRequest("?slug=wallie"));

    expect(response.status).toBe(401);
    expect(mocked.rpc).not.toHaveBeenCalled();
  });

  it("does not expose database errors", async () => {
    signedIn();
    mocked.rpc.mockResolvedValue({ data: null, error: { message: "private detail" } });

    const response = await GET(previewRequest("?slug=wallie"));

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: "Wallie could not check that address right now.",
    });
  });
});
