import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "./route";

const { loadFactoryInboxCounts, requireWorkspaceAccessById } = vi.hoisted(() => ({
  loadFactoryInboxCounts: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
}));
vi.mock("@/lib/workspaces/access", () => ({ requireWorkspaceAccessById }));
vi.mock("@/lib/factories/inbox", async (original) => ({
  ...(await original<typeof import("@/lib/factories/inbox")>()),
  loadFactoryInboxCounts,
}));

const workspaceId = "57300000-0000-4000-8000-000000000010";
const factoryId = "57300000-0000-4000-8000-000000000011";
const counts = { counts: { review: 2, clarification: 1 }, total: 3 };

function request(query = "") {
  return new Request(
    `https://wallie.test/api/factories/inbox/counts?workspaceId=${workspaceId}${query}`,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  requireWorkspaceAccessById.mockResolvedValue({
    ok: true,
    context: { supabase: {}, workspace: { id: workspaceId } },
  });
  loadFactoryInboxCounts.mockResolvedValue(counts);
});

describe("Inbox counts route", () => {
  it("serves the workspace-wide count privately", async () => {
    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual(counts);
    expect(requireWorkspaceAccessById).toHaveBeenCalledWith(workspaceId);
    expect(loadFactoryInboxCounts).toHaveBeenCalledWith({
      supabase: {},
      workspaceId,
      factoryId: undefined,
    });
  });

  it("scopes the count to a requested factory", async () => {
    const response = await GET(request(`&factoryId=${factoryId}`));
    expect(response.status).toBe(200);
    expect(loadFactoryInboxCounts).toHaveBeenCalledWith({
      supabase: {},
      workspaceId,
      factoryId,
    });
  });

  it.each([
    "&factoryId=unknown",
    `&factoryId=${factoryId}&factoryId=${factoryId}`,
    "&workspaceId=unknown",
  ])("rejects a malformed or ambiguous scope", async (query) => {
    const response = await GET(request(query));
    expect(response.status).toBe(400);
    expect(requireWorkspaceAccessById).not.toHaveBeenCalled();
  });

  it("rejects a missing workspace before authenticating", async () => {
    const response = await GET(new Request("https://wallie.test/api/factories/inbox/counts"));
    expect(response.status).toBe(400);
    expect(requireWorkspaceAccessById).not.toHaveBeenCalled();
  });

  it("returns the access failure without counts", async () => {
    requireWorkspaceAccessById.mockResolvedValue({
      ok: false,
      error: "Workspace not found.",
      status: 404,
    });
    const response = await GET(request());
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({ error: "Workspace not found." });
    expect(loadFactoryInboxCounts).not.toHaveBeenCalled();
  });

  it("returns a noncacheable 404 for an inaccessible factory", async () => {
    loadFactoryInboxCounts.mockResolvedValue(null);
    const response = await GET(request(`&factoryId=${factoryId}`));
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({ code: "factory_unavailable" });
  });

  it("does not leak an internal read failure", async () => {
    loadFactoryInboxCounts.mockRejectedValue(new Error("database offline"));
    const response = await GET(request());
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "Could not load Inbox counts." });
  });
});
