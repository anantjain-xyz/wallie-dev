import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_LINEAR_ROUTING_CONFIG } from "@/lib/linear-routing/contracts";

const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
  saveLinearStatusMappings: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));

vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));

vi.mock("@/lib/linear-routing/server", () => ({
  saveLinearStatusMappings: mocked.saveLinearStatusMappings,
}));

import * as linearRoutingRoute from "./route";
import { PUT } from "./route";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

function requestWith(body: unknown) {
  return new Request(`http://localhost/api/workspaces/${WORKSPACE_ID}/linear-routing`, {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "PUT",
  });
}

function routeContext() {
  return { params: Promise.resolve({ workspaceId: WORKSPACE_ID }) };
}

function grantAccess() {
  mocked.requireWorkspaceAccessById.mockResolvedValue({
    context: {
      currentMember: { id: "member-1", is_active: true, kind: "human", role: "owner" },
      supabase: {},
      user: { id: "user-1" },
      workspace: { id: WORKSPACE_ID, name: "Wallie", slug: "wallie" },
    },
    ok: true,
  });
}

describe("PUT /api/workspaces/[workspaceId]/linear-routing", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("exposes only the PUT mutation handler", () => {
    expect(Object.keys(linearRoutingRoute).sort()).toEqual(["PUT"]);
  });

  it("saves workspace status mappings alone without touching stage routing", async () => {
    grantAccess();
    const admin = {};
    const { statusMappings } = DEFAULT_LINEAR_ROUTING_CONFIG;
    mocked.createSupabaseAdminClient.mockReturnValue(admin);
    mocked.saveLinearStatusMappings.mockResolvedValue(statusMappings);

    const response = await PUT(requestWith({ statusMappings }), routeContext());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ statusMappings });
    expect(mocked.saveLinearStatusMappings).toHaveBeenCalledWith({
      actorUserId: "user-1",
      admin,
      statusMappings,
      workspaceId: WORKSPACE_ID,
    });
  });

  it("refuses the retired combined payload instead of saving the mappings alone", async () => {
    grantAccess();

    const response = await PUT(
      requestWith({ ...DEFAULT_LINEAR_ROUTING_CONFIG, expectedFactoryRevisionId: null }),
      routeContext(),
    );

    expect(response.status).toBe(400);
    expect(mocked.saveLinearStatusMappings).not.toHaveBeenCalled();
  });

  it("rejects invalid status mappings", async () => {
    grantAccess();
    const statusMappings = { ...DEFAULT_LINEAR_ROUTING_CONFIG.statusMappings, rework: [] };

    const response = await PUT(requestWith({ statusMappings }), routeContext());

    expect(response.status).toBe(400);
    expect(mocked.saveLinearStatusMappings).not.toHaveBeenCalled();
  });

  it("maps a lost manager role to HTTP 403", async () => {
    grantAccess();
    mocked.createSupabaseAdminClient.mockReturnValue({});
    mocked.saveLinearStatusMappings.mockRejectedValue({ code: "42501" });

    const response = await PUT(
      requestWith({ statusMappings: DEFAULT_LINEAR_ROUTING_CONFIG.statusMappings }),
      routeContext(),
    );

    expect(response.status).toBe(403);
  });
});
