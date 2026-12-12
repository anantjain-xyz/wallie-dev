import { afterEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  createSupabaseServerClient: vi.fn(),
  ensureProfileForUser: vi.fn(),
  getSupabaseUserOrNull: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  ensureProfileForUser: mocked.ensureProfileForUser,
}));

vi.mock("@/lib/supabase/auth", () => ({
  getSupabaseUserOrNull: mocked.getSupabaseUserOrNull,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));

import { POST } from "./route";

function requestWith(body: unknown) {
  return new Request("http://localhost/api/workspaces", {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

describe("POST /api/workspaces", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("returns the workspace onboarding redirect for newly created workspaces", async () => {
    mocked.createSupabaseServerClient.mockResolvedValue({});
    mocked.createSupabaseAdminClient.mockReturnValue({ rpc: mocked.rpc });
    mocked.getSupabaseUserOrNull.mockResolvedValue({
      email: "owner@example.com",
      id: "user-1",
      user_metadata: {
        avatar_url: "https://example.com/avatar.png",
        full_name: "Ada Lovelace",
      },
    });
    mocked.rpc.mockResolvedValue({
      data: {
        id: "workspace-1",
        name: "Northwind Labs",
        slug: "northwind-labs",
      },
      error: null,
    });

    const response = await POST(requestWith({ name: "Northwind Labs", slug: "northwind-labs" }));

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      redirectTo: "/w/northwind-labs/onboarding",
      workspace: {
        id: "workspace-1",
        name: "Northwind Labs",
        slug: "northwind-labs",
      },
    });
    expect(mocked.rpc).toHaveBeenCalledWith("create_workspace", {
      actor_avatar_url: "https://example.com/avatar.png",
      actor_email: "owner@example.com",
      actor_full_name: "Ada Lovelace",
      actor_user_id: "user-1",
      requested_slug: "northwind-labs",
      workspace_name: "Northwind Labs",
    });
  });

  it("reports an address lost to concurrent creates as a conflict", async () => {
    mocked.createSupabaseServerClient.mockResolvedValue({});
    mocked.createSupabaseAdminClient.mockReturnValue({ rpc: mocked.rpc });
    mocked.getSupabaseUserOrNull.mockResolvedValue({ id: "user-1", user_metadata: {} });
    mocked.rpc.mockResolvedValue({
      data: null,
      error: { code: "23505", message: "duplicate key value violates unique constraint" },
    });

    const response = await POST(requestWith({ name: "Wallie", slug: "" }));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "That address was just taken. Try again or choose another address.",
    });
  });

  it("keeps other database failures opaque", async () => {
    mocked.createSupabaseServerClient.mockResolvedValue({});
    mocked.createSupabaseAdminClient.mockReturnValue({ rpc: mocked.rpc });
    mocked.getSupabaseUserOrNull.mockResolvedValue({ id: "user-1", user_metadata: {} });
    mocked.rpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "private" } });

    const response = await POST(requestWith({ name: "Wallie", slug: "" }));

    expect(response.status).toBe(500);
  });
});
