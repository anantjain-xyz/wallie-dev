import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  access: vi.fn(),
  disconnect: vi.fn(),
}));

vi.mock("@/lib/app-url", () => ({ resolveAppOrigin: () => "https://wallie.dev" }));
vi.mock("@/features/github/service", () => ({
  disconnectGitHubInstallationForWorkspace: mocked.disconnect,
}));
vi.mock("@/lib/workspaces/access", () => ({ requireWorkspaceAccessById: mocked.access }));

import { POST } from "./route";

const workspaceId = "22222222-2222-4222-8222-222222222222";

function request({
  origin = "https://wallie.dev",
  workspace = workspaceId,
}: { origin?: string | null; workspace?: string } = {}) {
  const body = new URLSearchParams({ workspaceId: workspace });
  return new Request("https://wallie.dev/api/github/disconnect", {
    method: "POST",
    body,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      ...(origin ? { Origin: origin } : {}),
    },
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocked.access.mockResolvedValue({
    ok: true,
    context: { user: { id: "user-1" }, workspace: { id: workspaceId, slug: "acme" } },
  });
  mocked.disconnect.mockResolvedValue(true);
});

describe("POST /api/github/disconnect", () => {
  it("unlinks only the managed workspace and returns to its integrations page", async () => {
    const response = await POST(request());

    expect(mocked.access).toHaveBeenCalledWith(workspaceId, { requireManager: true });
    expect(mocked.disconnect).toHaveBeenCalledExactlyOnceWith(workspaceId);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://wallie.dev/w/acme/workspace/integrations?github=disconnected",
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it.each([
    { ok: false, status: 403, error: "Only workspace owners and admins can manage this." },
    { ok: false, status: 401, error: "Sign in before managing workspace settings." },
  ])("refuses a caller without manager access ($status)", async (denied) => {
    mocked.access.mockResolvedValue(denied);

    const response = await POST(request());

    expect(response.status).toBe(denied.status);
    expect(await response.json()).toEqual({ error: denied.error });
    expect(mocked.disconnect).not.toHaveBeenCalled();
  });

  it.each([null, "https://attacker.invalid"])(
    "refuses a cross-site form post (origin %s)",
    async (origin) => {
      const response = await POST(request({ origin }));

      expect(response.status).toBe(403);
      expect(mocked.access).not.toHaveBeenCalled();
      expect(mocked.disconnect).not.toHaveBeenCalled();
    },
  );

  it("rejects a malformed workspace id before checking access", async () => {
    const response = await POST(request({ workspace: "not-a-uuid" }));

    expect(response.status).toBe(400);
    expect(mocked.access).not.toHaveBeenCalled();
    expect(mocked.disconnect).not.toHaveBeenCalled();
  });
});
